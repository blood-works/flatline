/** Synthetic provider contract for the restore rehearsal in fault_transactions.ts. */
import { Database } from "bun:sqlite";
import assert from "node:assert";
import { join } from "node:path";

import { parseJsonStrict } from "../verdicts/history-verdict.ts";
import {
  type AnyRow,
  deepEqual,
  normalizeTuple,
  runSyncChecked,
  sqliteBackup,
} from "../upgrades/test-journal-upgrade.ts";

export type StateRows = Record<string, AnyRow[]>;
export type UnpackFn = (rows: AnyRow[]) => AnyRow[];
export type HoldFn<T> = (marker: string) => Promise<T> | T;

export interface TrialLike {
  folder: string;
  binary: string;
  url: string | null;
  armed: boolean;
  env: Record<string, string>;
  psql(statement: string): string;
  setup(): void;
  state(stop?: number | null): StateRows;
  read(): string;
  hold<T>(step: string, fn: HoldFn<T>): Promise<T>;
  kill(step: string): Promise<string>;
  remember_approval(rows: StateRows, key: string): void;
  reopen_twice(step: string): Promise<StateRows>;
  import_journal(current: string, before: StateRows): Promise<StateRows>;
  clone(): TrialLike;
}

class AsyncEvent {
  private signaled = false;
  private waiters: Array<() => void> = [];

  set(): void {
    if (this.signaled) return;
    this.signaled = true;
    const list = this.waiters;
    this.waiters = [];
    for (const fn of list) fn();
  }

  async wait(timeoutSec: number): Promise<boolean> {
    if (this.signaled) return true;
    return await new Promise<boolean>((resolvePromise) => {
      let settled = false;
      const onSet = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolvePromise(true);
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.waiters = this.waiters.filter((w) => w !== onSet);
        resolvePromise(false);
      }, timeoutSec * 1000);
      this.waiters.push(onSet);
    });
  }
}

export class Gateway {
  /** The operation ledger is durable outside both workflow journals.
   *
   * The unique reservation is permanent. An ambiguous send is never retried
   * here, even after provider deduplication expires. A receipt is separate
   * evidence. This conservative fixture does not authorize negative decisions.
   */
  readonly path: string;
  readonly provider: string;

  constructor(folder: string) {
    this.path = join(folder, "authority.db");
    this.provider = join(folder, "provider.db");
    const authDb = new Database(this.path, { safeIntegers: true });
    try {
      authDb.exec(`
        CREATE TABLE authority(scope TEXT, op TEXT, payload TEXT,
            PRIMARY KEY(scope, op)) WITHOUT ROWID;
        CREATE TABLE reviews(scope TEXT, op TEXT, run TEXT, command TEXT,
            attempt INTEGER, decision TEXT);
      `);
    } finally {
      authDb.close();
    }
    const provDb = new Database(this.provider, { safeIntegers: true });
    try {
      provDb.exec(`
        CREATE TABLE requests(scope TEXT, op TEXT, tick INTEGER);
        CREATE TABLE captures(scope TEXT, op TEXT, tick INTEGER,
            amount INTEGER, receipt INTEGER PRIMARY KEY);
        CREATE TABLE replies(receipt INTEGER);
      `);
    } finally {
      provDb.close();
    }
  }

  reserve(run: string, intent: AnyRow): string {
    const raw = String(intent.payload_json);
    const data = parseJsonStrict(raw) as AnyRow;
    const scope = String(data.scope);
    const op = String(data.operation);
    const db = new Database(this.path, { safeIntegers: true });
    try {
      db.exec("PRAGMA busy_timeout = 5000;");
      const tx = db.transaction(() => {
        const inserted = db
          .query(
            "INSERT INTO authority VALUES (?,?,?) ON CONFLICT(scope,op) DO NOTHING",
          )
          .run(scope, op, raw).changes;
        const priorRow = db
          .query("SELECT payload FROM authority WHERE scope=? AND op=?")
          .values(scope, op);
        const prior = String(priorRow[0][0]);
        const decision = inserted ? "send" : prior === raw ? "park" : "conflict";
        db.query("INSERT INTO reviews VALUES (?,?,?,?,?,?)").run(
          scope,
          op,
          run,
          String(intent.idempotency_key),
          Number(intent.attempt),
          decision,
        );
        return decision;
      });
      return tx();
    } finally {
      db.close();
    }
  }

  capture(intent: AnyRow, tick: number, lose_reply = false): number | null {
    // The payment service itself deduplicates for only ten logical ticks.
    const data = parseJsonStrict(String(intent.payload_json)) as AnyRow;
    const scope = String(data.scope);
    const op = String(data.operation);
    const db = new Database(this.provider, { safeIntegers: true });
    try {
      db.exec("PRAGMA busy_timeout = 5000;");
      const tx = db.transaction(() => {
        db.query("INSERT INTO requests VALUES (?,?,?)").run(scope, op, tick);
        const previous = db
          .query("SELECT receipt FROM captures WHERE scope=? AND op=? AND tick>?")
          .values(scope, op, tick - 10);
        let receipt: number;
        if (previous.length > 0) {
          receipt = Number(previous[0][0]);
        } else {
          const nextRow = db
            .query("SELECT coalesce(max(receipt),41)+1 FROM captures")
            .values();
          receipt = Number(nextRow[0][0]);
          db.query("INSERT INTO captures VALUES (?,?,?,?,?)").run(
            scope,
            op,
            tick,
            Number(data.amount),
            receipt,
          );
        }
        if (!lose_reply) {
          db.query("INSERT INTO replies VALUES (?)").run(receipt);
          return receipt;
        }
        return null;
      });
      return tx();
    } finally {
      db.close();
    }
  }

  dedupe_window(tick: number): unknown[][] {
    const db = new Database(this.provider, { safeIntegers: true });
    try {
      db.exec("PRAGMA busy_timeout = 5000;");
      return db
        .query("SELECT receipt FROM captures WHERE tick>?")
        .values(tick - 10)
        .map(normalizeTuple);
    } finally {
      db.close();
    }
  }

  inspect(table: string): unknown[][] {
    const path = table === "authority" || table === "reviews" ? this.path : this.provider;
    const db = new Database(path, { safeIntegers: true });
    try {
      db.exec("PRAGMA busy_timeout = 5000;");
      return db.query(`SELECT * FROM ${table}`).values().map(normalizeTuple);
    } finally {
      db.close();
    }
  }
}

export function snapshot(original: TrialLike): string {
  if (!original.url) {
    const dest = join(original.folder, "backup.db");
    sqliteBackup(join(original.folder, "journal.db"), dest);
    return dest;
  }
  const url = new URL(original.url);
  const env: Record<string, string> = {
    ...original.env,
    PGPASSWORD: process.env.PGPASSWORD ?? "",
    PGSSLMODE: "disable",
  };
  return runSyncChecked(
    [
      "pg_dump",
      "-w",
      "-h",
      "127.0.0.1",
      "-U",
      "postgres",
      "-p",
      String(url.port),
      "--no-owner",
      "--no-acl",
      url.pathname.slice(1),
    ],
    { env, timeoutMs: 30_000 },
  );
}

export function restore(backup: string, trial: TrialLike): void {
  if (trial.url) {
    // pg_dump >=17 emits a session setting absent from PostgreSQL 16.
    const marker = "CREATE TABLE ";
    const idx = backup.indexOf(marker);
    if (idx !== -1) {
      const preamble = backup.slice(0, idx).replaceAll("SET transaction_timeout = 0;\n", "");
      trial.psql(preamble + backup.slice(idx));
    } else {
      trial.psql(backup.replaceAll("SET transaction_timeout = 0;\n", ""));
    }
  } else {
    sqliteBackup(backup, join(trial.folder, "journal.db"));
  }
}

export async function commit(trial: TrialLike, step: string): Promise<StateRows> {
  const result = await trial.kill(step);
  assert(result === "COMMIT", `${step}: ${result}`);
  return await trial.reopen_twice(step);
}

export async function rehearse(
  original: TrialLike,
  restored: TrialLike,
  unpack: UnpackFn,
  tick: number,
): Promise<Record<string, unknown>> {
  const gateway = new Gateway(original.folder);
  const before = await commit(original, "create");
  const backup = snapshot(original);
  await commit(original, "original");

  async function claim(trial: TrialLike, index: number): Promise<AnyRow> {
    const key = `5:batch/1/${index}/6:charge`;
    trial.env.FAULT_KEY = key;
    const rows = await commit(trial, "reserve");
    const matched = unpack(rows.intents).filter((r) => r.idempotency_key === key);
    assert(matched.length === 1);
    const intent = matched[0];
    assert(intent.attempt === 1 && intent.status === "InFlight");
    return intent;
  }

  const first = await claim(original, 0);
  const committed = new AsyncEvent();
  const resume = new AsyncEvent();
  let oldWorkerDone = false;

  async function old_worker(): Promise<StateRows> {
    assert(gateway.reserve("old", first) === "send");
    assert(gateway.capture(first, 0, true) === null);
    committed.set();
    assert(await resume.wait(120));
    return await commit(original, "park");
  }

  const pending = old_worker().finally(() => {
    oldWorkerDone = true;
  });

  let changed: AnyRow = {};
  try {
    assert(await committed.wait(10));
    assert(deepEqual(gateway.dedupe_window(tick), tick < 10 ? [[42]] : []));
    restore(backup, restored);
    assert(deepEqual(await restored.reopen_twice("restored backup"), before));
    await commit(restored, "restored");
    changed = await claim(restored, 1);
    assert(first.idempotency_key !== changed.idempotency_key);
    assert(first.payload_json === changed.payload_json);
    assert(gateway.reserve("new", changed) === "park");
    const parked = await commit(restored, "park");
    assert(!oldWorkerDone);
    assert(deepEqual(gateway.inspect("replies"), []));
    assert(gateway.inspect("requests").length === 1 && gateway.inspect("captures").length === 1);
    assert(
      deepEqual(
        unpack(parked.intents)
          .filter((r) => r.cmd_index === 1)
          .map((r) => r.status),
        ["UnknownOutcome"],
      ),
    );
    const bad = {
      ...changed,
      payload_json: String(changed.payload_json).replace('"amount":12', '"amount":13'),
    };
    assert(gateway.reserve("new", bad) === "conflict");
    assert(
      deepEqual(
        gateway.inspect("reviews").map((row) => row[row.length - 1]),
        ["send", "park", "conflict"],
      ),
    );
  } finally {
    resume.set();
  }
  const old = await pending;
  assert(old.intents.some((r) => r.status === "UnknownOutcome"));

  // Only a provider-side settlement report can resolve a lost reply here.
  assert(deepEqual(gateway.inspect("captures"), [["shop", "order-1-part-1", 0, 12, 42]]));
  const reviewed = await commit(restored, "review");
  const audits = reviewed.audit_log.filter((x) => x.kind === "ActivityReconciled");
  assert(audits.length === 1);
  const audit = audits[0];
  const detail = parseJsonStrict(String(audit.detail)) as AnyRow;
  assert(audit.idempotency_key === changed.idempotency_key);
  assert(detail.expected_attempt === 1 && detail.outcome === "confirmed_succeeded");
  assert(detail.evidence.reference === "shop/order-1-part-1/42");
  const second = await claim(restored, 2);
  assert(gateway.reserve("new", second) === "send");
  assert(gateway.capture(second, tick) === 43);
  const final = await commit(restored, "receipt");
  const sortedCharges = unpack(final.intents)
    .filter((x) => x.activity_name === "charge")
    .map((x) => [x.cmd_index, x.status, x.output_json])
    .sort((a, b) => Number(a[0]) - Number(b[0]));
  assert(
    deepEqual(sortedCharges, [
      [1, "Succeeded", "42"],
      [2, "Succeeded", "43"],
    ]),
  );
  assert(
    deepEqual(gateway.inspect("requests"), [
      ["shop", "order-1-part-1", 0],
      ["shop", "order-1-part-2", tick],
    ]),
  );
  assert(
    deepEqual(gateway.inspect("captures"), [
      ["shop", "order-1-part-1", 0, 12, 42],
      ["shop", "order-1-part-2", tick, 12, 43],
    ]),
  );
  assert(deepEqual(gateway.inspect("replies"), [[43]]));
  return { requests: 2, captures: 2, replies: 1, refused: 2, reviewed: 1 };
}
