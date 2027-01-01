#!/usr/bin/env bun
/** C002 and U08. Commit observed, response never read, or first intent interrupted. */
import assert from "node:assert";
import { createConnection, type Socket } from "node:net";
import { join, resolve } from "node:path";

import { canonical, parseJsonStrict } from "../verdicts/history-verdict.ts";
import { sql } from "../upgrades/definition-protocol.ts";
import {
  type AnyRow,
  request,
  sleep,
  withDemo,
  withPostgres,
  withTempDir,
} from "../upgrades/test-journal-upgrade.ts";

export const ORDER = {
  order_id: "first",
  customer_id: "trial",
  amount_cents: 12900,
  simulate_crash_on_charge: false,
};
export const PATH = "/workflows/order%3Afirst";

async function postRead(port: number, amount: number): Promise<[number, AnyRow]> {
  const resp = await fetch(`http://127.0.0.1:${port}/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...ORDER, amount_cents: amount }),
    signal: AbortSignal.timeout(5_000),
  });
  const body = await resp.text();
  return [resp.status, resp.status === 201 ? (parseJsonStrict(body) as AnyRow) : {}];
}

function postUnread(port: number, amount: number): Promise<Socket> {
  const body = JSON.stringify({ ...ORDER, amount_cents: amount });
  return new Promise((resolvePromise, rejectPromise) => {
    const socket = createConnection({ host: "127.0.0.1", port }, () => {
      const payload =
        `POST /orders HTTP/1.1\r\n` +
        `Host: 127.0.0.1:${port}\r\n` +
        `Content-Type: application/json\r\n` +
        `Content-Length: ${Buffer.byteLength(body)}\r\n` +
        `Connection: close\r\n\r\n` +
        body;
      socket.write(payload, () => resolvePromise(socket));
    });
    socket.on("error", rejectPromise);
  });
}

function sqlCount(db: string, query: string): number {
  const raw = sql(db, query);
  if (typeof raw === "string") return Number.parseInt(raw.trim(), 10);
  return Number((raw[0] as unknown[])[0]);
}

export async function probe(
  writer: string,
  candidate: string,
  port: number,
): Promise<void> {
  for (const engine of ["sqlite", "pg"] as const) {
    for (const caseName of ["lost_reply", "legacy_partial", "current_rollback"] as const) {
      await withTempDir(async (tmp) => {
        async function runCase(db: string): Promise<void> {
          const binary = caseName === "legacy_partial" ? writer : candidate;
          await withDemo(binary, db, {}, async (p: number) => {
            await request(p, "/queues/inventory/pause", {});
          });
          if (caseName !== "lost_reply") {
            if (engine === "sqlite") {
              sql(
                db,
                "CREATE TRIGGER stop_order BEFORE INSERT ON intents BEGIN SELECT RAISE(ABORT,'first intent interrupted'); END",
              );
            } else {
              sql(
                db,
                "CREATE FUNCTION stop_order() RETURNS trigger LANGUAGE plpgsql AS $$ " +
                  "BEGIN RAISE EXCEPTION 'first intent interrupted'; END $$; " +
                  "CREATE TRIGGER stop_order BEFORE INSERT ON intents FOR EACH ROW EXECUTE FUNCTION stop_order()",
              );
            }
          }
          let unread: Socket | null = null;
          let initial: string | number = "";
          await withDemo(binary, db, {}, async (p: number) => {
            if (caseName === "lost_reply") {
              unread = await postUnread(p, 12900);
              // A different connection observes the durable decision before the process is stopped.
              const deadline = performance.now() + 5_000;
              while (
                sqlCount(db, "SELECT count(*) FROM intents WHERE workflow_id='order:first'") !== 1
              ) {
                assert(performance.now() < deadline);
                await sleep(20);
              }
              initial = "unread";
            } else {
              const [status] = await postRead(p, 12900);
              initial = status;
              assert(status >= 400);
            }
          });
          if (caseName === "lost_reply") {
            unread?.destroy();
          } else {
            sql(
              db,
              engine === "sqlite"
                ? "DROP TRIGGER stop_order"
                : "DROP TRIGGER stop_order ON intents; DROP FUNCTION stop_order()",
            );
          }
          const counts: number[] = [];
          for (const table of ["workflows", "audit_log", "intents", "signals", "timers"]) {
            counts.push(sqlCount(db, `SELECT count(*) FROM ${table} WHERE workflow_id='order:first'`));
          }
          const attempts: Array<Record<string, unknown>> = [];
          for (const first of [true, false, false]) {
            await withDemo(
              candidate,
              db,
              { upgrade: first && caseName === "legacy_partial" },
              async (p: number) => {
                const [same, body] = await postRead(p, 12900);
                const [changed] = await postRead(p, 12901);
                const d = await request(p, PATH);
                const env = d.envelope;
                attempts.push({
                  same,
                  deduplicated: body.deduplicated ?? null,
                  changed,
                  revision: env.revision,
                  version: env.definition_version,
                  audit: d.audit_log.length,
                  intents: d.intents.length,
                });
                if (d.intents.length > 0) {
                  assert(d.intents.length === 1);
                  const item = d.intents[0];
                  assert(item.attempt === 0 && item.status === "Pending");
                  assert((parseJsonStrict(item.payload_json) as AnyRow).amount_cents === 12900);
                }
              },
            );
          }
          console.log(canonical({ engine, case: caseName, initial, counts, attempts }));
        }

        if (engine === "sqlite") {
          await runCase(join(tmp, "db"));
        } else {
          await withPostgres(port, runCase);
        }
      });
    }
  }
}

function parseStartsArgs(argv: string[]) {
  const positional: string[] = [];
  let pgPort: number | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: bun verify/upgrade-probes/starts.ts <writer> <candidate> --pg-port PORT",
      );
      process.exit(0);
    } else if (arg === "--pg-port") {
      const raw = argv[++i];
      if (!raw || !/^\d+$/.test(raw)) throw new Error("--pg-port requires an integer");
      pgPort = Number.parseInt(raw, 10);
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length !== 2 || pgPort === null) {
    throw new Error("Expected <writer> <candidate> --pg-port PORT");
  }
  return { writer: resolve(positional[0]), candidate: resolve(positional[1]), pg_port: pgPort };
}

if (import.meta.main) {
  const args = parseStartsArgs(process.argv.slice(2));
  await probe(args.writer, args.candidate, args.pg_port);
}
