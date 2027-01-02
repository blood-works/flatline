#!/usr/bin/env bun
/** C054, U10 and U11. Compare a legacy reservation with a second order after upgrade. */
import assert from "node:assert";
import { join, resolve } from "node:path";

import { canonical, parseJsonStrict } from "../verdicts/history-verdict.ts";
import {
  complete,
  parked,
  pg_args,
  pgEnv,
  snapshot,
  sql,
} from "../upgrades/definition-protocol.ts";
import {
  type AnyRow,
  completed,
  deepEqual,
  isPgUrl,
  request,
  RESOLVE,
  runSyncChecked,
  sqliteBackup,
  submit,
  verify_binding,
  wait_for,
  withDemo,
  withPostgres,
  withTempDir,
} from "../upgrades/test-journal-upgrade.ts";

export {
  complete,
  completed,
  parked,
  pg_args,
  pgEnv,
  request,
  RESOLVE,
  snapshot,
  sql,
  submit,
  verify_binding,
  wait_for,
  withDemo,
  withPostgres,
  withTempDir,
};

export const CASES = [
  "donor",
  "intact",
  "payload",
  "snapshot",
  "result",
  "missing",
  "unreadable",
  "future",
] as const;

export function copy_database(db: string, target: string): void {
  if (!isPgUrl(db)) {
    sqliteBackup(db, target);
  } else {
    let raw = runSyncChecked(["pg_dump", ...pg_args(db)], { env: pgEnv() });
    raw = raw.replace("\nSET transaction_timeout = 0;\n", "\n");
    runSyncChecked(["psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", ...pg_args(target)], {
      env: pgEnv(),
      input: raw,
    });
  }
  assert(deepEqual(snapshot(db), snapshot(target)));
}

export function path(caseName: string): string {
  return `/workflows/order%3A${caseName}`;
}

export function activity(detail: AnyRow, name: string): AnyRow {
  const rows = detail.intents.filter((i: AnyRow) => i.activity_name === name);
  assert(rows.length === 1);
  return rows[0];
}

export async function seed(
  old: string,
  db: string,
): Promise<[Record<string, AnyRow>, Record<string, string>]> {
  const originals: Record<string, AnyRow> = {};
  // Synthetic provider for cli-v0.1.0 assigns res-<order_id>. Keep the expected
  // association outside the database and cross-check the unmodified writer.
  const receipts: Record<string, string> = {};
  for (const c of CASES) receipts[c] = `res-${c}`;
  await withDemo(old, db, {}, async (port: number) => {
    await request(port, "/queues/payments/pause", {});
    for (const c of CASES) {
      await submit(port, c, false);
      const row = await wait_for(
        port,
        path(c),
        (d) =>
          d.envelope.status_tag === "Charging" &&
          d.intents.some((i: AnyRow) => i.activity_name === "charge_payment"),
      );
      const reservation = activity(row, "reserve_inventory");
      const charge = activity(row, "charge_payment");
      assert(reservation.status === "Succeeded" && reservation.attempt === 1);
      assert(charge.status === "Pending" && charge.attempt === 0);
      assert(deepEqual(parseJsonStrict(reservation.output_json), { reservation_id: receipts[c] }));
      assert((parseJsonStrict(charge.payload_json) as AnyRow).reservation_id === receipts[c]);
      assert((parseJsonStrict(row.envelope.state_json) as AnyRow).reservation_id === receipts[c]);
      originals[c] = row;
    }
  });
  return [originals, receipts];
}

export function changed(raw: string, reservation: string): string {
  const value = parseJsonStrict(raw) as AnyRow;
  value.reservation_id = reservation;
  return canonical(value).replaceAll("'", "''");
}

export function prepare(db: string, rows: Record<string, AnyRow>, donor: string): void {
  for (const c of ["payload", "snapshot", "result"] as const) {
    const where = `workflow_id='order:${c}'`;
    const payload = changed(activity(rows[c], "charge_payment").payload_json, donor);
    sql(db, `UPDATE intents SET payload_json='${payload}' WHERE ${where} AND activity_name='charge_payment'`);
    if (c === "snapshot" || c === "result") {
      const state = changed(rows[c].envelope.state_json, donor);
      sql(db, `UPDATE workflows SET state_json='${state}' WHERE ${where}`);
    }
    if (c === "result") {
      const receipt = changed(activity(rows[c], "reserve_inventory").output_json, donor);
      sql(db, `UPDATE intents SET output_json='${receipt}' WHERE ${where} AND activity_name='reserve_inventory'`);
    }
  }
  sql(db, "DELETE FROM intents WHERE workflow_id='order:missing' AND activity_name='charge_payment'");
  sql(db, "UPDATE workflows SET state_json='{' WHERE workflow_id='order:unreadable'");
  sql(db, "UPDATE workflows SET schema_version=schema_version+1 WHERE workflow_id='order:future'");
}

export async function probe(
  old: string,
  candidate: string,
  original: string,
  db: string,
  backend: string,
): Promise<Record<string, AnyRow>> {
  const [rows, receipts] = await seed(old, original);
  const preserved = snapshot(original);
  copy_database(original, db);
  prepare(db, rows, receipts.donor);
  const records: Record<string, AnyRow> = {};
  let initial: Record<string, AnyRow> = {};
  for (const first of [true, false, false]) {
    await withDemo(candidate, db, { upgrade: first }, async (port: number) => {
      if (first) {
        assert((await request(port, "/queues/payments")).paused);
        initial = {};
        for (const c of CASES) {
          initial[c] = await request(port, path(c));
        }
        for (const c of CASES) {
          const items = initial[c].intents.filter((i: AnyRow) => i.activity_name === "charge_payment");
          assert(items.length === (c !== "missing" ? 1 : 0));
          if (items.length > 0) {
            assert(items[0].status === "Pending" && items[0].attempt === 0);
          }
        }
        await request(port, "/queues/payments/resume", {});
        for (const c of CASES) {
          if (c !== "missing" && initial[c].envelope.definition_version === 1) {
            await wait_for(port, path(c), completed);
          }
        }
      }
      for (const c of CASES) {
        const detail = await request(port, path(c));
        const env = detail.envelope;
        const entries = detail.audit_log.filter(
          (a: AnyRow) => a.event_name === "legacy_input_blocked",
        );
        const shipments = detail.intents
          .filter((i: AnyRow) => i.activity_name === "ship_order")
          .map((i: AnyRow) => (parseJsonStrict(i.payload_json) as AnyRow).reservation_id);
        if (c === "unreadable") assert(env.state_json === "{");
        if (c === "future") assert(env.schema_version === 2);
        assert(deepEqual(detail.audit_log.slice(0, rows[c].audit_log.length), rows[c].audit_log));
        const charges = detail.intents.filter((i: AnyRow) => i.activity_name === "charge_payment");
        const attempts = charges.map((i: AnyRow) => i.attempt);
        if (c === "donor" || c === "intact") {
          assert(env.status_tag === "Completed" && deepEqual(shipments, [receipts[c]]));
          assert(deepEqual(attempts, [1]) && entries.length === 0);
          assert(charges[0].payload_json === activity(rows[c], "charge_payment").payload_json);
        }
        if (env.definition_version === 0) {
          assert(env.state_json === initial[c].envelope.state_json);
          assert(deepEqual(detail.intents, initial[c].intents));
          assert(shipments.length === 0 && entries.length === 1);
        }
        const summary = {
          case: c,
          definition: env.definition_version,
          phase: env.status_tag,
          attempts,
          expected_reservation: receipts[c],
          shipments,
          diagnostics: entries.map((a: AnyRow) => (parseJsonStrict(a.detail) as AnyRow).field),
        };
        if (first) {
          records[c] = summary;
        } else {
          assert(deepEqual(summary, records[c]), `${canonical(summary)} !== ${canonical(records[c])}`);
        }
      }
    });
  }
  assert(deepEqual(preserved, snapshot(original)));
  console.log(
    canonical({
      backend,
      original_unchanged: true,
      reopens: 2,
      cases: Object.values(records),
    }),
  );
  return records;
}

export function verify(records: Record<string, AnyRow>): void {
  assert(deepEqual(Object.keys(records).sort(), [...CASES].sort()));
  for (const c of CASES.slice(2)) {
    const rec = records[c];
    assert(rec.definition === 0 && rec.diagnostics.length === 1, canonical(rec));
    assert(
      deepEqual(rec.attempts, c === "missing" ? [] : [0]) && rec.shipments.length === 0,
      canonical(rec),
    );
  }
}

function parseReservationArgs(argv: string[]) {
  const positional: string[] = [];
  let pgPort: number | null = null;
  let observe = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: bun verify/upgrade-probes/reservations.ts <old> <candidate> [--pg-port PORT] [--observe]",
      );
      process.exit(0);
    } else if (arg === "--pg-port") {
      const raw = argv[++i];
      if (!raw || !/^\d+$/.test(raw)) throw new Error("--pg-port requires an integer");
      pgPort = Number.parseInt(raw, 10);
    } else if (arg === "--observe") {
      observe = true;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length !== 2) throw new Error("Expected <old> <candidate>");
  return { old: resolve(positional[0]), candidate: resolve(positional[1]), pg_port: pgPort, observe };
}

if (import.meta.main) {
  const args = parseReservationArgs(process.argv.slice(2));
  assert(
    deepEqual(
      [args.old, args.candidate].map((p) => runSyncChecked([p, "--version"]).trim()),
      ["0.1.0", "0.1.1"],
    ),
  );
  const results: Array<Record<string, AnyRow>> = [];
  for (const backend of args.pg_port !== null ? (["sqlite", "pg"] as const) : (["sqlite"] as const)) {
    await withTempDir(async (folder) => {
      if (backend === "sqlite") {
        results.push(
          await probe(
            args.old,
            args.candidate,
            join(folder, "baseline"),
            join(folder, "copy"),
            backend,
          ),
        );
      } else {
        await withPostgres(args.pg_port!, async (original) => {
          await withPostgres(args.pg_port!, async (db) => {
            assert(String(sql(db, "SHOW server_version")).startsWith("16."));
            results.push(await probe(args.old, args.candidate, original, db, backend));
          });
        });
      }
    });
  }
  if (!args.observe) {
    for (const records of results) verify(records);
  }
}
