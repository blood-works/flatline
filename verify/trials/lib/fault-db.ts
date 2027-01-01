/** SQLite authority/provider Gateway database and catalogue fault-injection runner. */
import { Database } from "bun:sqlite";
import { join } from "node:path";

import {
  commitStep,
  normalizeInt,
  require,
  type Trial,
  unpack,
} from "../../operations/_trial.ts";
import { canonical, toBigInt } from "../trial-history.ts";

export class Gateway {
  path: string;
  provider: string;

  constructor(folder: string) {
    this.path = join(folder, "authority.db");
    this.provider = join(folder, "provider.db");
    const auth = new Database(this.path, { create: true });
    try {
      auth.exec(`
        CREATE TABLE authority(scope TEXT, op TEXT, payload TEXT,
            PRIMARY KEY(scope, op)) WITHOUT ROWID;
        CREATE TABLE reviews(scope TEXT, op TEXT, run TEXT, command TEXT,
            attempt INTEGER, decision TEXT);
      `);
    } finally {
      auth.close();
    }
    const prov = new Database(this.provider, { create: true });
    try {
      prov.exec(`
        CREATE TABLE requests(scope TEXT, op TEXT, tick INTEGER);
        CREATE TABLE captures(scope TEXT, op TEXT, tick INTEGER,
            amount INTEGER, receipt INTEGER PRIMARY KEY);
        CREATE TABLE replies(receipt INTEGER);
      `);
    } finally {
      prov.close();
    }
  }

  reserve(run: string, intent: Record<string, any>): "send" | "park" | "conflict" {
    const raw: string = intent.payload_json;
    const data = JSON.parse(raw);
    const db = new Database(this.path);
    try {
      db.exec("BEGIN IMMEDIATE");
      try {
        const res = db
          .query("INSERT INTO authority VALUES (?,?,?) ON CONFLICT(scope,op) DO NOTHING")
          .run(data.scope, data.operation, raw);
        const priorRow = db
          .query("SELECT payload FROM authority WHERE scope=? AND op=?")
          .get(data.scope, data.operation) as { payload: string };
        const decision: "send" | "park" | "conflict" =
          res.changes > 0 ? "send" : priorRow.payload === raw ? "park" : "conflict";
        db.query("INSERT INTO reviews VALUES (?,?,?,?,?,?)").run(
          data.scope,
          data.operation,
          run,
          intent.idempotency_key,
          Number(intent.attempt),
          decision,
        );
        db.exec("COMMIT");
        return decision;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    } finally {
      db.close();
    }
  }

  capture(intent: Record<string, any>, tick: number, loseReply = false): number | null {
    const data = JSON.parse(intent.payload_json);
    const db = new Database(this.provider);
    try {
      db.exec("BEGIN IMMEDIATE");
      try {
        db.query("INSERT INTO requests VALUES (?,?,?)").run(data.scope, data.operation, tick);
        const prev = db
          .query("SELECT receipt FROM captures WHERE scope=? AND op=? AND tick>?")
          .get(data.scope, data.operation, tick - 10) as { receipt: number } | null;
        let receipt: number;
        if (prev) {
          receipt = prev.receipt;
        } else {
          const maxRow = db
            .query("SELECT coalesce(max(receipt),41)+1 AS r FROM captures")
            .get() as { r: number };
          receipt = maxRow.r;
          db.query("INSERT INTO captures VALUES (?,?,?,?,?)").run(
            data.scope,
            data.operation,
            tick,
            data.amount,
            receipt,
          );
        }
        if (!loseReply) {
          db.query("INSERT INTO replies VALUES (?)").run(receipt);
          db.exec("COMMIT");
          return receipt;
        }
        db.exec("COMMIT");
        return null;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    } finally {
      db.close();
    }
  }

  inspect(table: "authority" | "reviews" | "requests" | "captures" | "replies"): unknown[][] {
    const dbPath = table === "authority" || table === "reviews" ? this.path : this.provider;
    const db = new Database(dbPath, { readonly: true, safeIntegers: true });
    try {
      const rows = db.query(`SELECT * FROM ${table}`).values();
      return rows.map((row) => row.map(normalizeInt));
    } finally {
      db.close();
    }
  }
}

export async function inject(trial: Trial, step: string, stops: number[]): Promise<void> {
  for (const ordinal of stops) {
    const before = trial.state(ordinal);
    const marker = await trial.kill(step);
    require(
      trial.url ? marker.includes("fault-probe") : marker === "BACKEND Error.Constraint",
      [step, marker],
    );
    require(canonical(trial.reopenTwice(step)) === canonical(before), [step, ordinal]);
  }
  trial.state(0);
}

export async function catalogue(
  trial: Trial,
  legacy: string | null = null,
): Promise<void> {
  const gateway = new Gateway(trial.folder);
  const candidate = trial.binary;
  if (legacy) {
    trial.binary = legacy;
  }
  await commitStep(trial, "order-new");
  if (!legacy) {
    trial.setup();
    await inject(trial, "order-ship", [1]);
  }
  require((await trial.kill("order-ship")) === "rejected-shipment forbidden 0 []", "order-ship");
  const denied = trial.reopenTwice("denied");
  require(
    denied.intents!.length === 0 &&
      denied.signals!.length === 0 &&
      gateway.inspect("requests").length === 0,
    "denied side effects",
  );
  require(toBigInt(unpack(denied.workflows!)[0]!.revision) === 0n, "denied revision");
  require((await trial.kill("order-refresh")) === "accepted 1 []", "order-refresh");
  const accepted = trial.reopenTwice("self-transition");
  require(toBigInt(unpack(accepted.workflows!)[0]!.revision) === 1n, "self-transition revision");
  require(denied.workflows![0]!.state_json === accepted.workflows![0]!.state_json, "state changed");

  let payment: string;
  if (!legacy) {
    await inject(trial, "order-pay", [1, 2, 3, 4, 5]);
    require(gateway.inspect("requests").length === 0, "requests before pay");
    const results = (await Promise.all([trial.kill("order-pay"), trial.kill("order-pay")])).sort();
    const acceptedList = results.filter((r) => r.startsWith("accepted "));
    require(acceptedList.length === 1, results);
    payment = acceptedList[0]!;
    const remaining = results.filter((r) => r !== payment);
    require(
      remaining.length === 1 &&
        (remaining[0] === "CONFLICT" || remaining[0] === "ignored-already paid 2 []"),
      results,
    );
  } else {
    payment = await trial.kill("order-pay");
  }

  const keys = ["5:batch/2/0/4:exit", "5:batch/2/1/4:book", "5:batch/2/2/5:enter"];
  const payParts = payment.split(" ");
  const payJson = payment.slice(payParts[0]!.length + 1 + payParts[1]!.length + 1);
  require(
    payment.startsWith("accepted 2 ") && canonical(JSON.parse(payJson)) === canonical(keys),
    payment,
  );
  const paid = trial.reopenTwice("paid");
  require((await trial.kill("order-pay")) === "ignored-already paid 2 []", "duplicate pay");
  const duplicate = trial.reopenTwice("duplicate");
  require(
    canonical(duplicate.intents) === canonical(paid.intents) &&
      canonical(duplicate.workflows) === canonical(paid.workflows),
    "duplicate pay mutated journal",
  );
  const intentSummary = unpack(paid.intents!)
    .map((i) => [Number(i.cmd_index), i.payload_json, i.idempotency_key])
    .sort((a, b) => Number(a[0]) - Number(b[0]));
  require(
    canonical(intentSummary) ===
      canonical([
        [0, "0", keys[0]],
        [1, "10", keys[1]],
        [2, "1", keys[2]],
      ]),
    intentSummary,
  );

  trial.env.FAULT_KEY = keys[1]!;
  trial.env.FAULT_REFERENCE = "shop/catalogue-book/42";
  const pending = await commitStep(trial, "saga-claim");
  const books = unpack(pending.intents!).filter((r) => r.activity_name === "book");
  require(books.length === 1, books);
  const book = books[0]!;
  require(book.status === "InFlight" && toBigInt(book.attempt) === 1n, book);
  const request = {
    ...book,
    payload_json: JSON.stringify({
      scope: "shop",
      operation: "catalogue-book",
      amount: Number.parseInt(book.payload_json, 10),
    }),
  };
  require(gateway.reserve("order", request) === "send", "reserve book");
  require(gateway.capture(request, 0, true) === null, "capture lost reply");

  if (legacy) {
    trial.binary = candidate;
    trial.env.FAULT_UPGRADE = "isolated";
    trial.read();
    delete trial.env.FAULT_UPGRADE;
    const before = trial.reopenTwice("import");
    require(toBigInt(before.workflows![0]!.definition_version) === 0n, "def version");
    const mapped = await commitStep(trial, "migrate");
    require(canonical(mapped.intents) === canonical(before.intents), "migrate changed intents");
  }

  // Explicitly report uncertainty using the original attempt and owner.
  const parked = await commitStep(trial, "park");
  require((await trial.kill("saga-claim")) === "NOT-CLAIMABLE", "parked claimable");
  require(canonical(await commitStep(trial, "recover")) === canonical(parked), "recover changed parked");
  require(
    canonical(gateway.inspect("captures")) === canonical([["shop", "catalogue-book", 0, 10, 42]]),
    "captures mismatch",
  );
  const reviewed = await commitStep(trial, "review");
  require(
    canonical(
      reviewed.intents!.filter((x) => x.activity_name === "book").map((x) => x.output_json),
    ) === canonical(["42"]),
    "review output mismatch",
  );
  require(
    gateway.inspect("requests").length === 1 && gateway.inspect("replies").length === 0,
    "unexpected extra provider traffic",
  );
}
