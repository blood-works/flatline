#!/usr/bin/env bun
/** FL-04/U05/U10. Stop the synthetic demo after a durable charge, before delivery. */
import assert from "node:assert";
import { join, resolve } from "node:path";

import { canonical, parseJsonStrict } from "../verdicts/history-verdict.ts";
import { sql } from "../upgrades/definition-protocol.ts";
import {
  type AnyRow,
  deepEqual,
  request,
  sleep,
  submit,
  wait_for,
  withDemo,
  withPostgres,
  withTempDir,
} from "../upgrades/test-journal-upgrade.ts";

export function verify_records(caseName: string, records: AnyRow[]): void {
  assert(
    records.length === 3 &&
      deepEqual(records[0], records[1]) &&
      deepEqual(records[1], records[2]),
    `${caseName}: ${canonical(records)}`,
  );
  const row = records[0];
  assert(row.version === 1 && row.blocked === 0);
  if (caseName === "control") {
    assert(row.phase === "Completed" && row.payment === "pay-receipt");
    assert(
      deepEqual(row.shipments, ["pay-receipt"]) &&
        row.delivery === "Processed" &&
        row.parked === 0,
    );
  } else {
    assert(
      caseName === "different_result" ||
        caseName === "missing_result" ||
        caseName === "same_value",
    );
    assert(row.phase === "Charging" && !row.payment && row.shipments.length === 0);
    assert(row.delivery === "Parked" && row.parked === 1);
  }
}

function cell(db: string, query: string): string {
  const raw = sql(db, query);
  if (typeof raw === "string") return raw.trim();
  assert(raw.length === 1);
  return String(raw[0][0]);
}

export async function probe(
  writer: string,
  candidate: string,
  port: number,
  verifyFlag = false,
): Promise<void> {
  const path = "/workflows/order%3Areceipt";
  const cases = verifyFlag
    ? (["control", "different_result", "missing_result", "same_value"] as const)
    : (["control", "different_result", "missing_result"] as const);

  for (const engine of ["sqlite", "pg"] as const) {
    for (const caseName of cases) {
      await withTempDir(async (tmp) => {
        async function runCase(db: string): Promise<void> {
          await withDemo(writer, db, {}, async () => {});
          if (engine === "sqlite") {
            sql(
              db,
              "CREATE TRIGGER wait_charge BEFORE UPDATE ON signals WHEN OLD.payload_json LIKE '%charge_payment%' " +
                "BEGIN SELECT RAISE(ABORT,'hold charge delivery'); END",
            );
          } else {
            sql(
              db,
              "CREATE FUNCTION wait_charge() RETURNS trigger LANGUAGE plpgsql AS $$ " +
                "BEGIN RAISE EXCEPTION 'hold charge delivery'; END $$; " +
                "CREATE TRIGGER wait_charge BEFORE UPDATE ON signals FOR EACH ROW " +
                "WHEN (OLD.payload_json LIKE '%charge_payment%') EXECUTE FUNCTION wait_charge()",
            );
          }
          let intent: AnyRow = {};
          await withDemo(writer, db, {}, async (p: number) => {
            await submit(p, "receipt", false);
            const old = await wait_for(
              p,
              path,
              (d) =>
                d.envelope.status_tag === "Charging" &&
                d.intents.some(
                  (i: AnyRow) => i.activity_name === "charge_payment" && i.status === "Succeeded",
                ),
            );
            assert(old.envelope.status_tag === "Charging");
            const intents = old.intents.filter((x: AnyRow) => x.activity_name === "charge_payment");
            assert(intents.length === 1);
            intent = intents[0];
            assert(deepEqual(parseJsonStrict(intent.output_json), { payment_id: "pay-receipt" }));
          });
          sql(
            db,
            engine === "sqlite"
              ? "DROP TRIGGER wait_charge"
              : "DROP TRIGGER wait_charge ON signals; DROP FUNCTION wait_charge()",
          );
          const where = "workflow_id='order:receipt' AND payload_json LIKE '%charge_payment%'";
          assert(cell(db, `SELECT status FROM signals WHERE ${where}`) === "Pending");
          const sig = parseJsonStrict(
            cell(db, `SELECT payload_json FROM signals WHERE ${where}`),
          ) as AnyRow;
          assert(
            sig.idempotency_key === intent.idempotency_key &&
              sig.output_json === intent.output_json,
          );
          if (caseName !== "control") {
            sig.output_json =
              caseName === "missing_result" ? "{}" : '{"payment_id":"different-receipt"}';
            if (caseName === "same_value") {
              sig.output_json = '{ "payment_id" : "pay-receipt" }';
              assert(sig.output_json !== intent.output_json);
              assert(
                deepEqual(
                  parseJsonStrict(sig.output_json),
                  parseJsonStrict(intent.output_json),
                ),
              );
            }
            const raw = canonical(sig).replaceAll("'", "''");
            sql(db, `UPDATE signals SET payload_json='${raw}' WHERE ${where}`);
          }
          const records: AnyRow[] = [];
          for (const first of [true, false, false]) {
            await withDemo(candidate, db, { upgrade: first }, async (p: number) => {
              const deadline =
                performance.now() + (verifyFlag ? 15_000 : first ? 2_000 : 300);
              let d: AnyRow = {};
              let env: AnyRow = {};
              let parkedLogs: AnyRow[] = [];
              while (true) {
                d = await request(p, path);
                env = d.envelope;
                parkedLogs = d.audit_log.filter((a: AnyRow) => a.kind === "SignalParked");
                if (
                  (verifyFlag && parkedLogs.length > 0) ||
                  env.definition_version === 0 ||
                  env.status_tag === "Completed" ||
                  performance.now() >= deadline
                ) {
                  break;
                }
                await sleep(80);
              }
              const savedList = d.intents.filter(
                (i: AnyRow) => i.activity_name === "charge_payment",
              );
              assert(savedList.length === 1);
              const saved = savedList[0];
              assert(saved.output_json === intent.output_json && saved.attempt === 1);
              const shipments = d.intents
                .filter((i: AnyRow) => i.activity_name === "ship_order")
                .map((i: AnyRow) => (parseJsonStrict(i.payload_json) as AnyRow).payment_id);
              const row: AnyRow = {
                version: env.definition_version,
                phase: env.status_tag,
                payment: (parseJsonStrict(env.state_json) as AnyRow).payment_id,
                shipments,
                delivery: cell(db, `SELECT status FROM signals WHERE ${where}`),
                blocked: d.audit_log.filter((a: AnyRow) => a.event_name === "legacy_input_blocked")
                  .length,
              };
              records.push(row);
              if (verifyFlag) {
                row.parked = parkedLogs.length;
                assert(row.version === 1 && saved.idempotency_key === intent.idempotency_key);
                if (caseName !== "control") {
                  assert(parkedLogs.length === 1, `${caseName}: ${canonical(row)}`);
                  const detail = parseJsonStrict(parkedLogs[0].detail) as AnyRow;
                  assert(detail.expected_attempt === 1);
                  assert(detail.signal_id === cell(db, `SELECT signal_id FROM signals WHERE ${where}`));
                }
              }
            });
          }
          if (verifyFlag) verify_records(caseName, records);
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

function parseReceiptArgs(argv: string[]) {
  const positional: string[] = [];
  let pgPort: number | null = null;
  let verifyFlag = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: bun verify/upgrade-probes/receipt.ts <writer> <candidate> --pg-port PORT [--verify]",
      );
      process.exit(0);
    } else if (arg === "--pg-port") {
      const raw = argv[++i];
      if (!raw || !/^\d+$/.test(raw)) throw new Error("--pg-port requires an integer");
      pgPort = Number.parseInt(raw, 10);
    } else if (arg === "--verify") {
      verifyFlag = true;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length !== 2 || pgPort === null) {
    throw new Error("Expected <writer> <candidate> --pg-port PORT [--verify]");
  }
  return {
    writer: resolve(positional[0]),
    candidate: resolve(positional[1]),
    pg_port: pgPort,
    verify: verifyFlag,
  };
}

if (import.meta.main) {
  const args = parseReceiptArgs(process.argv.slice(2));
  await probe(args.writer, args.candidate, args.pg_port, args.verify);
}
