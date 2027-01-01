/**
 * Run synthetic banking cases against an isolated TigerBeetle 0.18.2 cluster.
 *
 * Usage: bun apps/web/scripts/test-tigerbeetle.ts /path/to/tigerbeetle
 * The executable must already be installed. No external addresses are accepted.
 */

import { mkdtempSync, openSync, closeSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type JsonValue = string | number | bigint | boolean | null | JsonValue[] | { [key: string]: JsonValue };
type JsonObject = { [key: string]: JsonValue };
type ReplFn = (command: string) => JsonObject[];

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

type RowFields = Record<string, bigint | number | string | string[]>;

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

function payment(repl: ReplFn): void {
  // tiger_recovery_tests.blood / tiger_order. Keep both halves of the wide fields.
  accounts(repl, 826, [101, 102]);
  const key = (7n << 64n) | 17n;
  const order = transfer(key, 101, 102, 8750, 826, 7, {
    user_data_128: (19n << 64n) | 123n,
    user_data_64: 2n,
    user_data_32: 5n,
  });
  const created = create(repl, "transfers", [order]);
  equal(create(repl, "transfers", [order], ["exists"]), created, "duplicate timestamp");
  for (const [field, changed] of [
    ["amount", 8751n],
    ["user_data_128", 123n],
  ] as const) {
    create(repl, "transfers", [{ ...order, [field]: changed }], ["exists_with_different_" + field]);
  }
  lookup(
    repl,
    "transfers",
    new Map([[key, { ...order, flags: [], pending_id: 0n, timeout: 0n, timestamp: created[0]! }]]),
  );
  balances(repl, [
    [101, [8750, 0, 0, 0]],
    [102, [0, 8750, 0, 0]],
  ]);

  // Funding a constrained account does not revive its failed transfer ID.
  accounts(repl, 826, [103, 104], { debitLimit: [103] });
  const refused = transfer(key + 1n, 103, 104, 100, 826);
  create(repl, "transfers", [refused], ["exceeds_credits"]);
  create(repl, "transfers", [transfer(key + 2n, 104, 103, 100, 826)]);
  create(repl, "transfers", [refused], ["id_already_failed"]);
  lookup(repl, "transfers", new Map([[key + 2n, { amount: 100n }]]), [key + 1n]);
  balances(repl, [
    [103, [0, 100, 0, 0]],
    [104, [100, 0, 0, 0]],
  ]);
}

function card(repl: ReplFn): void {
  // tiger_hold_tests.blood / tb_opening. Offset accounts reproduce the
  // customer's outstanding debit and the merchant's unrelated pending credit.
  accounts(repl, 1, [10, 11, 12], { debitLimit: [11] });
  create(repl, "transfers", [
    transfer(13, 10, 11, 120, 1),
    transfer(14, 11, 10, 30, 1),
    transfer(15, 10, 12, 16, 1),
    transfer(16, 11, 10, 10, 1, 1, { flags: "pending" }),
    transfer(17, 10, 12, 5, 1, 1, { flags: "pending" }),
  ]);
  balances(repl, [
    [11, [30, 120, 10, 0]],
    [12, [0, 16, 0, 5]],
  ]);
  const hold = transfer(18, 11, 12, 80, 1, 1, { flags: "pending", timeout: 300n });
  create(repl, "transfers", [hold]);
  balances(repl, [
    [11, [30, 120, 90, 0]],
    [12, [0, 16, 0, 85]],
  ]);
  create(repl, "transfers", [{ id: 19n, pending_id: 18n, amount: 60n, flags: "post_pending_transfer" }]);
  create(
    repl,
    "transfers",
    [{ id: 20n, pending_id: 18n, flags: "void_pending_transfer" }],
    ["pending_transfer_already_posted"],
  );
  lookup(
    repl,
    "transfers",
    new Map([
      [18n, { ...hold, flags: ["pending"] }],
      [19n, transfer(19, 11, 12, 60, 1, 1, { pending_id: 18n, flags: ["post_pending_transfer"] })],
    ]),
    [20n],
  );
  balances(repl, [
    [11, [90, 120, 10, 0]],
    [12, [0, 76, 0, 5]],
  ]);
}

function sweep(repl: ReplFn): void {
  // tiger_sweep_tests.blood / sweep_deposit and sweep_loan. Add a concurrent
  // 170 debit after the 250 forecast so only 130 of the 500 cap can post.
  accounts(repl, 826, [21, 22, 33], { debitLimit: [22], creditLimit: [33] });
  create(repl, "transfers", [
    transfer(80, 21, 22, 1000, 826),
    transfer(81, 22, 21, 600, 826),
    transfer(82, 22, 21, 100, 826, 1, { flags: "pending" }),
    transfer(83, 21, 22, 900, 826, 1, { flags: "pending" }),
    transfer(84, 33, 21, 600, 826),
    transfer(85, 21, 33, 200, 826),
    transfer(86, 21, 33, 150, 826, 1, { flags: "pending" }),
    transfer(87, 33, 21, 750, 826, 1, { flags: "pending" }),
  ]);
  balances(repl, [
    [22, [600, 1000, 100, 900]],
    [33, [600, 200, 750, 150]],
  ]);
  const plan = transfer(9001, 22, 33, 500, 826, 11, {
    user_data_64: 401n,
    flags: "balancing_debit|balancing_credit",
  });
  create(repl, "transfers", [transfer(88, 22, 21, 170, 826), plan]);
  lookup(
    repl,
    "transfers",
    new Map([[9001n, { ...plan, amount: 130n, flags: ["balancing_debit", "balancing_credit"] }]]),
  );
  // The stored amount alone cannot prove the original cap. Even a different
  // cap may return exists. A new mandate with no remaining room posts zero.
  create(repl, "transfers", [{ ...plan, amount: 200n }], ["exists"]);
  create(repl, "transfers", [{ ...plan, id: 9002n, user_data_64: 402n }]);
  lookup(
    repl,
    "transfers",
    new Map([
      [9001n, { amount: 130n }],
      [9002n, { amount: 0n, user_data_64: 402n }],
    ]),
  );
  balances(repl, [
    [22, [900, 1000, 100, 900]],
    [33, [600, 330, 750, 150]],
  ]);
}

function exchange(repl: ReplFn): void {
  // tiger_fx_tests.blood / tb_fx_order. Use a different deal and IDs for the
  // initial liquidity refusal. The fourth transfer has its own disposition.
  accounts(repl, 840, [1, 2, 5, 6, 7], { debitLimit: [1, 7] });
  accounts(repl, 356, [3, 4, 8], { debitLimit: [3] });
  create(repl, "transfers", [transfer(90, 5, 1, 10035, 840)]);

  const chain = (first: bigint, deal: bigint): RowFields[] => [
    transfer(first, 1, 2, 10000, 840, 1, { user_data_128: deal, flags: "linked" }),
    transfer(first + 1n, 3, 4, 824214, 356, 2, { user_data_128: deal, flags: "linked" }),
    transfer(first + 2n, 1, 2, 35, 840, 3, { user_data_128: deal }),
  ];

  const independent = transfer(204, 5, 6, 1, 840);
  create(
    repl,
    "transfers",
    [...chain(201n, 8n), independent],
    ["linked_event_failed", "exceeds_credits", "linked_event_failed", "created"],
  );
  lookup(repl, "transfers", new Map([[204n, independent]]), [201n, 202n, 203n]);
  balances(repl, [
    [1, [0, 10035, 0, 0]],
    [2, [0, 0, 0, 0]],
    [3, [0, 0, 0, 0]],
    [4, [0, 0, 0, 0]],
    [6, [0, 1, 0, 0]],
  ]);

  create(repl, "transfers", [transfer(91, 8, 3, 824214, 356)]);
  const order = chain(101n, 7n);
  create(
    repl,
    "transfers",
    [...order, transfer(104, 7, 6, 1, 840)],
    ["created", "created", "created", "exceeds_credits"],
  );
  // 0.18.2 returns the linked flag on individual rows. There is no peer ID
  // in that flag. Check the persisted deal key and all three transfer IDs.
  lookup(
    repl,
    "transfers",
    new Map([
      [101n, { ...order[0]!, flags: ["linked"] }],
      [102n, { ...order[1]!, flags: ["linked"] }],
      [103n, { ...order[2]!, flags: [] }],
    ]),
    [104n],
  );
  balances(repl, [
    [1, [10035, 10035, 0, 0]],
    [2, [0, 10035, 0, 0]],
    [3, [824214, 824214, 0, 0]],
    [4, [0, 824214, 0, 0]],
    [6, [0, 1, 0, 0]],
    [7, [0, 0, 0, 0]],
  ]);
}

function journal(repl: ReplFn): Map<bigint, RowFields> {
  // tiger_journal_entry_tests.blood / tb_journal_order. Deposit liabilities
  // and fee income are credit-normal. The nostro asset is debit-normal.
  accounts(repl, 840, [41, 42, 43], { debitLimit: [41, 43], creditLimit: [42] });

  const legs = (firstId: bigint, paymentId: bigint): RowFields[] => [
    transfer(firstId, 41, 42, 10000, 840, 1, { user_data_128: paymentId, flags: "linked" }),
    transfer(firstId + 1n, 41, 43, 200, 840, 2, { user_data_128: paymentId }),
  ];

  // Only the principal fits. Neither transfer may survive the fee refusal.
  const funding = transfer(490, 42, 41, 10000, 840);
  create(repl, "transfers", [funding]);
  create(repl, "transfers", legs(491n, 122n), ["linked_event_failed", "exceeds_credits"]);
  // Include a known transfer because the CLI reports a fully empty lookup as an error.
  lookup(repl, "transfers", new Map([[490n, funding]]), [491n, 492n]);
  balances(repl, [
    [41, [0, 10000, 0, 0]],
    [42, [10000, 0, 0, 0]],
    [43, [0, 0, 0, 0]],
  ]);

  // A distinct approved payment starts with the fixture's $200 deposit.
  create(repl, "transfers", [transfer(500, 42, 41, 10000, 840)]);
  const rows = legs(501n, 123n);
  const stamps = create(repl, "transfers", rows);
  const original = new Map<bigint, RowFields>([
    [501n, { ...rows[0]!, timestamp: stamps[0]!, flags: ["linked"], user_data_64: 0n }],
    [502n, { ...rows[1]!, timestamp: stamps[1]!, flags: [], user_data_64: 0n }],
  ]);
  lookup(repl, "transfers", original, [491n, 492n]);
  balances(repl, [
    [41, [10200, 20000, 0, 0]],
    [42, [20000, 10000, 0, 0]],
    [43, [0, 200, 0, 0]],
  ]);
  return original;
}

function correction(repl: ReplFn, original: Map<bigint, RowFields>): void {
  // tiger_correction_tests.blood / rebate_row. Reduce the fee from $2 to
  // $1.25 by appending a credit. Both original entries must remain intact.
  const rebate = transfer(503, 43, 41, 75, 840, 3, { user_data_128: 123n, user_data_64: 502n });
  const stamps = create(repl, "transfers", [rebate]);
  equal(create(repl, "transfers", [rebate], ["exists"]), stamps, "duplicate fee correction");
  create(repl, "transfers", [{ ...rebate, user_data_64: 501n }], ["exists_with_different_user_data_64"]);
  create(repl, "transfers", [{ ...rebate, amount: 76n }], ["exists_with_different_amount"]);
  const combined = new Map(original);
  combined.set(503n, {
    ...rebate,
    timestamp: stamps[0]!,
    flags: [],
    pending_id: 0n,
    timeout: 0n,
    user_data_32: 0n,
  });
  lookup(repl, "transfers", combined);
  balances(repl, [
    [41, [10200, 20075, 0, 0]],
    [42, [20000, 10000, 0, 0]],
    [43, [75, 200, 0, 0]],
  ]);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("-h") || args.includes("--help") || args.length !== 1) {
    const out = args.includes("-h") || args.includes("--help") ? console.log : console.error;
    out("Usage: bun apps/web/scripts/test-tigerbeetle.ts /path/to/tigerbeetle");
    process.exit(args.includes("-h") || args.includes("--help") ? 0 : 2);
  }
  const binary = realpathSync(args[0]!);
  await withCluster(binary, (repl) => {
    for (const [name, fn] of [
      ["payment", payment],
      ["card", card],
      ["sweep", sweep],
      ["exchange", exchange],
    ] as const) {
      fn(repl);
      console.log(`${name}: passed`);
    }
    const original = journal(repl);
    console.log("journal: passed");
    correction(repl, original);
    console.log("correction: passed");
  });
}

if (import.meta.main) {
  await main();
}
