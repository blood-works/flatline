#!/usr/bin/env bun
/** FL-19 / U10. Recover paid orders with pending shipments and a reviewed receipt. */
import assert from "node:assert";
import { join, resolve } from "node:path";

import { canonical, parseJsonStrict } from "../verdicts/history-verdict.ts";
import { type AnyRow, deepEqual, runSyncChecked } from "../upgrades/test-journal-upgrade.ts";
import {
  activity,
  completed,
  copy_database,
  path,
  request,
  RESOLVE,
  snapshot,
  sql,
  submit,
  wait_for,
  withDemo,
  withPostgres,
  withTempDir,
} from "./reservations.ts";

export const CONTROLS = ["paid", "reviewed"] as const;
export const CASES = ["paid", "reviewed", "foreign", "prior", "changed", "absent"] as const;
export const REVIEW = "provider-review-23";

export async function seed(old: string, db: string): Promise<Record<string, AnyRow>> {
  const rows: Record<string, AnyRow> = {};
  await withDemo(old, db, {}, async (port: number) => {
    await request(port, "/queues/shipping/pause", {});
    for (const c of CASES) {
      await submit(port, c, c === "reviewed");
      if (c === "reviewed") {
        const uncertain = await wait_for(
          port,
          path(c),
          (row) => (parseJsonStrict(row.envelope.state_json) as AnyRow).unknown_charge_key,
        );
        const charge = activity(uncertain, "charge_payment");
        assert(charge.status === "UnknownOutcome" && charge.attempt === 1);
        const decision = {
          idempotency_key: charge.idempotency_key,
          outcome: { ConfirmedSucceeded: { output_json: JSON.stringify({ payment_id: REVIEW }) } },
        };
        assert((await request(port, RESOLVE, decision)).status === "Succeeded");
      }
      const row = await wait_for(port, path(c), (d) => d.envelope.status_tag === "Shipping");
      const ship = activity(row, "ship_order");
      const paid = activity(row, "charge_payment");
      const expected = c === "reviewed" ? REVIEW : `pay-${c}`;
      assert(ship.status === "Pending" && ship.attempt === 0);
      assert(paid.status === "Succeeded" && paid.attempt === 1);
      assert((parseJsonStrict(ship.payload_json) as AnyRow).payment_id === expected);
      assert(deepEqual(parseJsonStrict(paid.output_json), { payment_id: expected }));
      assert(
        row.audit_log.some(
          (a: AnyRow) =>
            a.kind === (c === "reviewed" ? "ActivityReconciled" : "ActivityCompleted") &&
            a.idempotency_key === paid.idempotency_key,
        ),
      );
      rows[c] = row;
    }
  });
  return rows;
}

export function edit(db: string, rows: Record<string, AnyRow>): void {
  // The completed payment evidence in the original copy is retained separately.
  function replacement(raw: string): string {
    const obj = parseJsonStrict(raw) as AnyRow;
    return canonical({ ...obj, payment_id: "pay-paid" }).replaceAll("'", "''");
  }
  for (const c of ["foreign", "changed"] as const) {
    const where = `workflow_id='order:${c}'`;
    const ship = replacement(activity(rows[c], "ship_order").payload_json);
    sql(db, `UPDATE intents SET payload_json='${ship}' WHERE ${where} AND activity_name='ship_order'`);
    if (c === "foreign") {
      const result = replacement(activity(rows[c], "charge_payment").output_json);
      const state = replacement(rows[c].envelope.state_json);
      sql(
        db,
        `UPDATE intents SET output_json='${result}' WHERE ${where} AND activity_name='charge_payment'`,
      );
      sql(db, `UPDATE workflows SET state_json='${state}' WHERE ${where}`);
    }
  }
  const ship = activity(rows.prior, "ship_order");
  assert(ship.workflow_revision === 3 && String(ship.idempotency_key).includes("/3/0/"));
  const moved = String(ship.idempotency_key).replace("/3/0/", "/2/0/");
  sql(
    db,
    `UPDATE intents SET workflow_revision=workflow_revision-1, idempotency_key='${moved}' ` +
      "WHERE workflow_id='order:prior' AND activity_name='ship_order'",
  );
  sql(db, "DELETE FROM intents WHERE workflow_id='order:absent' AND activity_name='ship_order'");
}

export async function probe(
  old: string,
  candidate: string,
  original: string,
  db: string,
  engine: string,
): Promise<Record<string, AnyRow>> {
  const rows = await seed(old, original);
  const snap = snapshot(original);
  copy_database(original, db);
  edit(db, rows);
  const observations: Record<string, AnyRow> = {};
  let before: Record<string, AnyRow> = {};
  for (const first of [true, false, false]) {
    await withDemo(candidate, db, { upgrade: first }, async (port: number) => {
      if (first) {
        assert((await request(port, "/queues/shipping")).paused);
        before = {};
        for (const c of CASES) before[c] = await request(port, path(c));
        await request(port, "/queues/shipping/resume", {});
        for (const [c, row] of Object.entries(before)) {
          if (c !== "absent" && row.envelope.definition_version === 1) {
            await wait_for(port, path(c), completed);
          }
        }
      }
      for (const c of CASES) {
        const detail = await request(port, path(c));
        const env = detail.envelope;
        const charge = activity(detail, "charge_payment");
        assert(charge.status === "Succeeded" && charge.attempt === 1);
        assert(deepEqual(detail.audit_log.slice(0, rows[c].audit_log.length), rows[c].audit_log));
        const ships = detail.intents.filter((i: AnyRow) => i.activity_name === "ship_order");
        const used = ships
          .filter((i: AnyRow) => Boolean(i.attempt))
          .map((i: AnyRow) => (parseJsonStrict(i.payload_json) as AnyRow).payment_id);
        const blocked = detail.audit_log
          .filter((a: AnyRow) => a.event_name === "legacy_input_blocked")
          .map((a: AnyRow) => (parseJsonStrict(a.detail) as AnyRow).field);
        if (env.definition_version === 0) {
          assert(
            deepEqual(detail.intents, before[c].intents) && deepEqual(env, before[c].envelope),
          );
        }
        if ((c === "paid" || c === "reviewed") && env.definition_version === 1) {
          assert(charge.output_json === activity(rows[c], "charge_payment").output_json);
          assert(
            activity(detail, "ship_order").payload_json ===
              activity(rows[c], "ship_order").payload_json,
          );
        }
        const result = {
          case: c,
          version: env.definition_version,
          phase: env.status_tag,
          original_receipt: (parseJsonStrict(activity(rows[c], "charge_payment").output_json) as AnyRow)
            .payment_id,
          dispatched: used,
          attempts: ships.map((i: AnyRow) => i.attempt),
          review: blocked,
        };
        if (first) {
          observations[c] = result;
        } else {
          assert(
            deepEqual(observations[c], result),
            `${canonical(observations[c])} !== ${canonical(result)}`,
          );
        }
      }
    });
  }
  assert(deepEqual(snapshot(original), snap));
  console.log(
    canonical({
      engine,
      original_unchanged: true,
      reopens: 2,
      cases: Object.values(observations),
    }),
  );
  return observations;
}

export function verify(observations: Record<string, AnyRow>): void {
  assert(deepEqual(Object.keys(observations).sort(), [...CASES].sort()));
  for (const [c, row] of Object.entries(observations)) {
    if (c === "paid" || c === "reviewed") {
      assert(
        row.phase === "Completed" && row.version === 1 && row.review.length === 0,
        canonical(row),
      );
      assert(
        deepEqual(row.attempts, [1]) && deepEqual(row.dispatched, [row.original_receipt]),
        canonical(row),
      );
    } else {
      assert(row.version === 0 && row.review.length === 1, canonical(row));
      assert(
        row.dispatched.length === 0 && !row.attempts.some((a: number) => Boolean(a)),
        canonical(row),
      );
    }
  }
}

function parseShippingArgs(argv: string[]) {
  const positional: string[] = [];
  let pgPort: number | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: bun verify/upgrade-probes/shipping.ts <old> <candidate> [--pg-port PORT]",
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
  if (positional.length !== 2) throw new Error("Expected <old> <candidate>");
  return { old: resolve(positional[0]), candidate: resolve(positional[1]), pg_port: pgPort };
}

if (import.meta.main) {
  const args = parseShippingArgs(process.argv.slice(2));
  assert(
    deepEqual(
      [args.old, args.candidate].map((p) => runSyncChecked([p, "--version"]).trim()),
      ["0.1.0", "0.1.1"],
    ),
  );
  const results: Array<Record<string, AnyRow>> = [];
  for (const engine of args.pg_port !== null ? (["sqlite", "pg"] as const) : (["sqlite"] as const)) {
    await withTempDir(async (folder) => {
      if (engine === "sqlite") {
        results.push(
          await probe(
            args.old,
            args.candidate,
            join(folder, "original"),
            join(folder, "trial"),
            engine,
          ),
        );
      } else {
        await withPostgres(args.pg_port!, async (origin) => {
          await withPostgres(args.pg_port!, async (target) => {
            assert(String(sql(target, "SHOW server_version")).startsWith("16."));
            results.push(await probe(args.old, args.candidate, origin, target, engine));
          });
        });
      }
    });
  }
  for (const result of results) verify(result);
}
