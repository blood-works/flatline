#!/usr/bin/env bun
/** FL-17/19/20. Exercise historical order compatibility in synthetic local journals. */
import assert from "node:assert";
import { join, resolve } from "node:path";

import { canonical, parseJsonStrict } from "../verdicts/history-verdict.ts";
import { complete, parked, sql } from "../upgrades/definition-protocol.ts";
import {
  type AnyRow,
  completed,
  deepEqual,
  request,
  wait_for,
  withDemo,
  withPostgres,
  withTempDir,
} from "../upgrades/test-journal-upgrade.ts";

export function literal(value: unknown): string {
  return `'${canonical(value).replaceAll("'", "''")}'`;
}

export async function probe(
  writer: string,
  candidate: string,
  port: number,
): Promise<void> {
  const cases = [
    "control",
    "wrong_type",
    "amount_cents",
    "order_id",
    "customer_id",
    "reservation_id",
    "foreign_unknown_key",
    "missing_charge_audit",
    "stale_receipt",
  ] as const;

  for (const engine of ["sqlite", "pg"] as const) {
    for (const caseName of cases) {
      await withTempDir(async (tmp) => {
        async function runCase(db: string): Promise<void> {
          let control: AnyRow = {};
          let original: AnyRow = {};
          let charge: AnyRow = {};
          await withDemo(writer, db, { seed: true }, async (p: number) => {
            control = await wait_for(p, complete, completed);
            original = await wait_for(
              p,
              parked,
              (d) => (parseJsonStrict(d.envelope.state_json) as AnyRow).unknown_charge_key,
            );
            const items = await request(p, "/intents/unknown-outcomes");
            assert(Array.isArray(items) && items.length === 1);
            charge = items[0];
            assert(charge.activity_name === "charge_payment" && charge.attempt === 1);
          });
          const state = parseJsonStrict(original.envelope.state_json) as AnyRow;
          const payload = parseJsonStrict(charge.payload_json) as AnyRow;
          assert(
            ["order_id", "amount_cents", "customer_id", "reservation_id"].every((k) =>
              deepEqual(payload[k], state[k]),
            ),
          );
          assert(state.unknown_charge_key === charge.idempotency_key);
          const others = control.intents.filter((x: AnyRow) => x.activity_name === "charge_payment");
          assert(others.length === 1);
          const other = others[0];
          const wf = "workflow_id='order:demo-crash-1'";
          const what = `${wf} AND activity_name='charge_payment'`;
          if (caseName === "foreign_unknown_key") {
            state.unknown_charge_key = other.idempotency_key;
            sql(db, `UPDATE workflows SET state_json=${literal(state)} WHERE ${wf}`);
          } else if (caseName === "missing_charge_audit") {
            sql(
              db,
              `DELETE FROM audit_log WHERE ${wf} AND idempotency_key=(SELECT idempotency_key FROM intents WHERE ${what})`,
            );
          } else if (caseName === "stale_receipt") {
            sql(
              db,
              `UPDATE intents SET output_json=${literal({ payment_id: "other-receipt" })} WHERE ${what}`,
            );
          } else if (caseName !== "control") {
            if (caseName === "wrong_type") {
              payload.amount_cents = "bad";
            } else if (caseName === "amount_cents") {
              payload.amount_cents = Number(payload.amount_cents) + 1;
            } else {
              payload[caseName] = `different-${payload[caseName]}`;
            }
            sql(db, `UPDATE intents SET payload_json=${literal(payload)} WHERE ${what}`);
          }

          const versions: number[] = [];
          const blocked: number[] = [];
          const control_versions: number[] = [];
          const attempts: Array<[number, string]> = [];
          for (const first of [true, false, false]) {
            await withDemo(candidate, db, { upgrade: first }, async (p: number) => {
              const detail = await request(p, parked);
              const good = await request(p, complete);
              versions.push(detail.envelope.definition_version);
              control_versions.push(good.envelope.definition_version);
              blocked.push(
                detail.audit_log.filter((a: AnyRow) => a.event_name === "legacy_input_blocked")
                  .length,
              );
              const payments = detail.intents.filter(
                (v: AnyRow) => v.activity_name === "charge_payment",
              );
              assert(payments.length === 1);
              const payment = payments[0];
              attempts.push([payment.attempt, payment.status]);
              assert(deepEqual(parseJsonStrict(payment.payload_json), payload));
              assert(deepEqual(parseJsonStrict(detail.envelope.state_json), state));
              if (caseName === "missing_charge_audit") {
                assert(
                  !detail.audit_log.some((a: AnyRow) => a.idempotency_key === charge.idempotency_key),
                );
              }
              if (caseName === "stale_receipt") {
                assert(
                  deepEqual(parseJsonStrict(payment.output_json), {
                    payment_id: "other-receipt",
                  }),
                );
              }
            });
          }
          console.log(
            canonical({
              engine,
              case: caseName,
              versions,
              blocked,
              unaffected: control_versions,
              charge: attempts,
            }),
          );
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

function parseOrderArgs(argv: string[]) {
  const positional: string[] = [];
  let pgPort: number | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      console.log("Usage: bun verify/upgrade-probes/order.ts <writer> <candidate> --pg-port PORT");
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
  const args = parseOrderArgs(process.argv.slice(2));
  await probe(args.writer, args.candidate, args.pg_port);
}
