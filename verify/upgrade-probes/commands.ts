#!/usr/bin/env bun
/** FL-09, FL-19 and U10. A historical order has one payment instruction at one position. */
import assert from "node:assert";
import { join, resolve } from "node:path";

import { canonical, parseJsonStrict } from "../verdicts/history-verdict.ts";
import { type AnyRow, deepEqual, sleep } from "../upgrades/test-journal-upgrade.ts";
import {
  activity,
  completed,
  copy_database,
  path,
  request,
  snapshot,
  sql,
  submit,
  wait_for,
  withDemo,
  withPostgres,
  withTempDir,
} from "./reservations.ts";

export const CASES = [
  "control",
  "missing",
  "duplicate",
  "moved",
  "wrong-key",
  "wrong-revision",
] as const;

// The historical writer stores unsigned counters as order-preserving signed integers.
export const COLUMNS = [
  "idempotency_key",
  "workflow_id",
  "workflow_revision",
  "cmd_index",
  "queue",
  "priority",
  "activity_name",
  "payload_json",
  "status",
  "attempt",
  "retry_attempt",
  "lease_owner",
  "lease_expires_at_ns",
  "next_attempt_at_ns",
  "progress_json",
  "output_json",
  "error_detail",
  "created_at_ns",
  "updated_at_ns",
] as const;

export async function seed(old: string, db: string): Promise<Record<string, AnyRow>> {
  const before: Record<string, AnyRow> = {};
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
      const payment = activity(row, "charge_payment");
      assert(payment.status === "Pending" && payment.attempt === 0);
      assert(payment.cmd_index === 0 && payment.workflow_revision === 2 && row.envelope.revision === 2);
      assert(String(payment.idempotency_key).endsWith("/2/0/14:charge_payment"));
      before[c] = payment;
    }
  });
  return before;
}

export function change(db: string, caseName: string, payment: AnyRow): void {
  const clause = `workflow_id='order:${caseName}' AND activity_name='charge_payment'`;
  const second = String(payment.idempotency_key).replace("/2/0/", "/2/1/");
  assert(second !== payment.idempotency_key && !second.includes("'"));
  if (caseName === "missing") {
    sql(db, `DELETE FROM intents WHERE ${clause}`);
  } else if (caseName === "duplicate") {
    const mapping: Record<string, string> = {
      idempotency_key: `'${second}'`,
      cmd_index: "cmd_index+1",
    };
    const fields = COLUMNS.map((name) => mapping[name] ?? name).join(",");
    sql(db, `INSERT INTO intents (${COLUMNS.join(",")}) SELECT ${fields} FROM intents WHERE ${clause}`);
  } else if (caseName === "moved") {
    sql(db, `UPDATE intents SET idempotency_key='${second}', cmd_index=cmd_index+1 WHERE ${clause}`);
  } else if (caseName === "wrong-key") {
    sql(db, `UPDATE intents SET idempotency_key='${second}' WHERE ${clause}`);
  } else if (caseName === "wrong-revision") {
    sql(db, `UPDATE intents SET workflow_revision=workflow_revision+1 WHERE ${clause}`);
  } else {
    assert(caseName === "control");
  }
}

export function charges(row: AnyRow): AnyRow[] {
  return row.intents
    .filter((i: AnyRow) => i.activity_name === "charge_payment")
    .sort((a: AnyRow, b: AnyRow) =>
      String(a.idempotency_key) < String(b.idempotency_key)
        ? -1
        : String(a.idempotency_key) > String(b.idempotency_key)
          ? 1
          : 0,
    );
}

export async function probe(
  old: string,
  candidate: string,
  db: string,
  copied: string,
  engine: string,
): Promise<Record<string, AnyRow>> {
  const before = await seed(old, db);
  const baseline = snapshot(db);
  copy_database(db, copied);
  for (const c of CASES) change(copied, c, before[c]);
  const observed: Record<string, AnyRow> = {};
  let initial: Record<string, AnyRow> = {};
  for (const first of [true, false, false]) {
    await withDemo(candidate, copied, { upgrade: first }, async (port: number) => {
      if (first) {
        assert((await request(port, "/queues/payments")).paused);
        initial = {};
        for (const c of CASES) initial[c] = await request(port, path(c));
        for (const [c, row] of Object.entries(initial)) {
          const items = charges(row);
          const expectedCount = c === "missing" ? 0 : c === "duplicate" ? 2 : 1;
          assert(items.length === expectedCount);
          assert(
            items.every((i) => i.payload_json === before[c].payload_json && i.attempt === 0),
          );
        }
        await request(port, "/queues/payments/resume", {});
        await wait_for(port, path("control"), completed);
        const until = performance.now() + 5_000;
        while (performance.now() < until) {
          const samples: AnyRow[] = [];
          for (const c of CASES.slice(1)) samples.push(await request(port, path(c)));
          if (
            samples.every(
              (r) =>
                r.envelope.definition_version === 0 ||
                charges(r).length === 0 ||
                (charges(r).every((i) => i.status === "Succeeded") && completed(r)),
            )
          ) {
            break;
          }
          await sleep(100);
        }
      }
      for (const c of CASES) {
        const row = await request(port, path(c));
        const env = row.envelope;
        const items = charges(row);
        const itemKeys = new Set(items.map((i) => i.idempotency_key));
        const reports = row.audit_log
          .filter((a: AnyRow) => a.event_name === "legacy_input_blocked")
          .map((a: AnyRow) => (parseJsonStrict(a.detail) as AnyRow).field);
        const paid = row.audit_log
          .filter((a: AnyRow) => a.kind === "ActivityCompleted" && itemKeys.has(a.idempotency_key))
          .map((a: AnyRow) => a.idempotency_key);
        const ships = row.intents
          .filter((i: AnyRow) => i.activity_name === "ship_order")
          .map((i: AnyRow) => i.attempt);
        if (c === "control") {
          assert(
            completed(row) &&
              deepEqual(paid, [before[c].idempotency_key]) &&
              deepEqual(ships, [1]),
          );
        }
        if (env.definition_version === 0) {
          assert(
            deepEqual(row.intents, initial[c].intents) && deepEqual(env, initial[c].envelope),
          );
        }
        const observation = {
          case: c,
          version: env.definition_version,
          phase: env.status_tag,
          attempts: items.map((i) => i.attempt),
          statuses: items.map((i) => i.status),
          successful_keys: [...paid].sort(),
          shipments: ships,
          review: reports,
        };
        if (first) {
          observed[c] = observation;
        } else {
          assert(
            deepEqual(observation, observed[c]),
            `${canonical(observation)} !== ${canonical(observed[c])}`,
          );
        }
      }
    });
  }
  assert(deepEqual(snapshot(db), baseline));
  console.log(
    canonical({
      engine,
      original_unchanged: true,
      reopens: 2,
      cases: Object.values(observed),
    }),
  );
  return observed;
}

export function verify(records: Record<string, AnyRow>): void {
  assert(deepEqual(Object.keys(records).sort(), [...CASES].sort()));
  for (const c of CASES.slice(1)) {
    const row = records[c];
    assert(row.version === 0 && row.review.length === 1, canonical(row));
    assert(
      row.successful_keys.length === 0 &&
        row.shipments.length === 0 &&
        !row.attempts.some((a: number) => Boolean(a)),
      canonical(row),
    );
  }
}

function parseCommandArgs(argv: string[]) {
  const positional: string[] = [];
  let pgPort: number | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: bun verify/upgrade-probes/commands.ts <old> <candidate> [--pg-port PORT]",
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
  const args = parseCommandArgs(process.argv.slice(2));
  const results: Array<Record<string, AnyRow>> = [];
  for (const engine of args.pg_port !== null ? (["sqlite", "pg"] as const) : (["sqlite"] as const)) {
    await withTempDir(async (folder) => {
      if (engine === "sqlite") {
        results.push(
          await probe(args.old, args.candidate, join(folder, "old"), join(folder, "trial"), engine),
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
  for (const record of results) verify(record);
}
