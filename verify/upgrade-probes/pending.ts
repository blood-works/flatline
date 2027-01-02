#!/usr/bin/env bun
/** U03/U10. Upgrade a real never-claimed synthetic charge. No external payment service. */
import assert from "node:assert";
import { join, resolve } from "node:path";

import { canonical, parseJsonStrict } from "../verdicts/history-verdict.ts";
import { sql } from "../upgrades/definition-protocol.ts";
import {
  type AnyRow,
  completed,
  deepEqual,
  request,
  sleep,
  submit,
  wait_for,
  withDemo,
  withPostgres,
  withTempDir,
} from "../upgrades/test-journal-upgrade.ts";

export function charge(d: AnyRow): AnyRow {
  const items = d.intents.filter((v: AnyRow) => v.activity_name === "charge_payment");
  assert(items.length === 1);
  return items[0];
}

export async function probe(
  writer: string,
  candidate: string,
  port: number,
): Promise<void> {
  const order = "/workflows/order%3Aheld";
  const cases = [
    "control",
    "wrong_type",
    "order_id",
    "amount_cents",
    "missing_reserve_receipt",
  ] as const;

  for (const engine of ["sqlite", "pg"] as const) {
    for (const caseName of cases) {
      await withTempDir(async (tmp) => {
        async function runCase(db: string): Promise<void> {
          let c: AnyRow = {};
          let payload: AnyRow = {};
          await withDemo(writer, db, {}, async (p: number) => {
            await request(p, "/queues/payments/pause", {});
            await submit(p, "held", false);
            const old = await wait_for(
              p,
              order,
              (d) =>
                d.envelope.status_tag === "Charging" &&
                d.intents.some((i: AnyRow) => i.activity_name === "charge_payment"),
            );
            c = charge(old);
            assert(c.attempt === 0 && c.status === "Pending");
            assert(old.audit_log.some((a: AnyRow) => a.kind === "ActivityCompleted"));
            payload = parseJsonStrict(c.payload_json) as AnyRow;
            assert(payload.order_id === "held" && payload.amount_cents === 12900);
          });
          const what = "workflow_id='order:held' AND activity_name='charge_payment'";
          if (caseName === "missing_reserve_receipt") {
            sql(db, "DELETE FROM audit_log WHERE workflow_id='order:held' AND kind='ActivityCompleted'");
          } else if (caseName !== "control") {
            if (caseName === "order_id") {
              payload.order_id = "unrelated";
            } else {
              payload.amount_cents = caseName === "amount_cents" ? 12901 : "bad";
            }
            const raw = canonical(payload).replaceAll("'", "''");
            sql(db, `UPDATE intents SET payload_json='${raw}' WHERE ${what}`);
          }
          const records: Array<Record<string, unknown>> = [];
          for (const first of [true, false, false]) {
            await withDemo(candidate, db, { upgrade: first }, async (p: number) => {
              if (first) {
                const before = await request(p, order);
                const bc = charge(before);
                assert(bc.attempt === 0 && bc.status === "Pending");
                assert((await request(p, "/queues/payments")).paused);
                await request(p, "/queues/payments/resume", {});
                if (before.envelope.definition_version === 1) {
                  await wait_for(p, order, completed);
                } else {
                  await sleep(600);
                }
              }
              const d = await request(p, order);
              const item = charge(d);
              assert(
                item.idempotency_key === c.idempotency_key &&
                  deepEqual(parseJsonStrict(item.payload_json), payload),
              );
              const state = parseJsonStrict(d.envelope.state_json) as AnyRow;
              assert(state.order_id === "held" && state.amount_cents === 12900);
              records.push({
                version: d.envelope.definition_version,
                phase: d.envelope.status_tag,
                attempt: item.attempt,
                status: item.status,
                payment: state.payment_id,
                blocked: d.audit_log.filter((a: AnyRow) => a.event_name === "legacy_input_blocked")
                  .length,
              });
            });
          }
          console.log(canonical({ engine, case: caseName, records }));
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

function parsePendingArgs(argv: string[]) {
  const positional: string[] = [];
  let pgPort: number | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: bun verify/upgrade-probes/pending.ts <writer> <candidate> --pg-port PORT",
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
  const args = parsePendingArgs(process.argv.slice(2));
  await probe(args.writer, args.candidate, args.pg_port);
}
