/** Transactional DDL, role isolation, input fencing, interrupted-start, admission, and race checks. */
import assert from "node:assert";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, openSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { canonical, parseJsonStrict } from "../../verdicts/history-verdict.ts";
import { resolve_and_reopen, verify_binding } from "../journal/cases.ts";
import {
  cleanDemoEnv,
  completed,
  isPgUrl,
  request,
  submit,
  wait_for,
  withDemo,
} from "../journal/postgres.ts";
import { acquireExclusiveFileLock, type AnyRow, deepEqual, sleep } from "../journal/process.ts";
import {
  AsyncBarrier,
  COLUMNS,
  complete,
  copyDb,
  parked,
  refuse,
  sendRawHttpPost,
  snapshot,
  sql,
  sqlScalarCount,
  TABLES,
} from "./fixtures.ts";

export async function exercise(
  old: string,
  candidate: string,
  db: string,
  backup: string,
): Promise<void> {
  let control: AnyRow = {};
  let pending: AnyRow = {};
  let charge: AnyRow = {};
  await withDemo(old, db, { seed: true }, async (port: number) => {
    control = await wait_for(port, complete, completed);
    pending = await wait_for(
      port,
      parked,
      (d) => (parseJsonStrict(d.envelope.state_json) as AnyRow).unknown_charge_key,
    );
    const items = await request(port, "/intents/unknown-outcomes");
    assert(Array.isArray(items) && items.length === 1);
    charge = items[0];
  });
  assert(charge.attempt === 1);
  copyDb(db, backup);
  assert(deepEqual(snapshot(db), snapshot(backup)));
  await refuse(candidate, db, "blocked journal");
  for (const [table, column] of COLUMNS) {
    // Interrupt each migration step with a DDL conflict. Earlier ALTERs and
    // any metadata changes must roll back before a second open.
    sql(db, `ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
    await refuse(candidate, db, "failed to open", true);
    sql(db, `ALTER TABLE ${table} DROP COLUMN ${column}`);
  }
  let cleanup: string;
  if (!isPgUrl(db)) {
    sql(
      db,
      "CREATE TRIGGER reject_activation BEFORE INSERT ON schema_meta " +
        "BEGIN SELECT RAISE(ABORT,'blocked activation'); END",
    );
    cleanup = "DROP TRIGGER reject_activation";
  } else {
    sql(db, "ALTER TABLE schema_meta ADD CONSTRAINT reject_activation CHECK(value='1')");
    cleanup = "ALTER TABLE schema_meta DROP CONSTRAINT reject_activation";
  }
  await refuse(candidate, db, "failed to open", true);
  sql(db, cleanup);
  // Last safe downgrade point. The legacy writer never sees an activated DB.
  await withDemo(old, db, {}, async (port: number) => {
    assert(deepEqual(await request(port, complete), control));
    assert(deepEqual(await request(port, parked), pending));
  });

  await resolve_and_reopen(candidate, db, control, pending, charge, {
    payment_id: "historical-demo-receipt",
  });
  // Restore the pre-activation backup in isolation. Reconcile with the *same*
  // provider receipt. Reusing the legacy worker here would bypass the guard.
  await resolve_and_reopen(candidate, backup, control, pending, charge, {
    payment_id: "historical-demo-receipt",
  });
  const snap = snapshot(db);
  assert(Array.isArray(snap) ? snap.length > 0 : snap.length > 0);
  sql(db, "UPDATE schema_meta SET value='3' WHERE key='active_protocol'");
  await refuse(candidate, db, "blocked journal", true);
  sql(db, "UPDATE schema_meta SET value='2' WHERE key='active_protocol'");
  await withDemo(candidate, db, {}, async (port: number) => {
    assert(deepEqual((await request(port, "/intents/unknown-outcomes")).items, []));
  });
}

export async function worker_role(candidate: string, db: string): Promise<void> {
  /** Exercise an activated database without ownership or CREATE privilege. */
  const role = `flatline_worker_${randomBytes(12).toString("hex")}`;
  const password = randomBytes(24).toString("hex");
  const atIndex = db.indexOf("@");
  assert(atIndex !== -1);
  const workerDb = `postgres://${role}:${password}@${db.slice(atIndex + 1)}`;
  sql(db, `CREATE ROLE ${role} LOGIN PASSWORD '${password}'`);
  try {
    sql(
      db,
      `GRANT USAGE ON SCHEMA public TO ${role};` +
        `GRANT SELECT ON schema_meta TO ${role};` +
        `GRANT SELECT, INSERT, UPDATE ON ${TABLES.slice(1).join(",")} TO ${role}`,
    );
    // PostgreSQL requires UPDATE on one column for SELECT FOR SHARE.
    await refuse(candidate, workerDb, "failed to open");
    sql(db, `GRANT UPDATE(key) ON schema_meta TO ${role}`);
    await withDemo(candidate, workerDb, {}, async (port: number) => {
      await submit(port, "role-check", false);
      await wait_for(port, "/workflows/order%3Arole-check", completed);
    });
    assert(String(sql(db, "SELECT value FROM schema_meta WHERE key='active_protocol'")).trim() === "2");
  } finally {
    sql(
      db,
      `REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${role};` +
        `REVOKE USAGE ON SCHEMA public FROM ${role}; DROP ROLE ${role}`,
    );
  }
}

export async function incompatible_input(
  old: string,
  candidate: string,
  db: string,
  field: string | null = null,
): Promise<void> {
  /** A broken old charge is retained and fenced while a neighbour runs. */
  let control: AnyRow = {};
  let charge: AnyRow = {};
  await withDemo(old, db, { seed: true }, async (port: number) => {
    control = await wait_for(port, complete, completed);
    await wait_for(
      port,
      parked,
      (d) => (parseJsonStrict(d.envelope.state_json) as AnyRow).unknown_charge_key,
    );
    const items = await request(port, "/intents/unknown-outcomes");
    assert(Array.isArray(items) && items.length === 1);
    charge = items[0];
  });
  const payload = parseJsonStrict(charge.payload_json) as AnyRow;
  if (field === "amount_cents") {
    payload[field] = Number(payload[field]) + 1;
  } else if (field === "order_id") {
    payload[field] = "demo-ok-1";
  } else {
    payload.amount_cents = "sensitive-test-value";
  }
  const raw = canonical(payload);
  assert(!raw.includes("'"));
  sql(
    db,
    `UPDATE intents SET payload_json='${raw}' WHERE activity_name='charge_payment' ` +
      "AND workflow_id='order:demo-crash-1'",
  );
  let bad: AnyRow = {};
  await withDemo(candidate, db, { upgrade: true }, async (port: number) => {
    verify_binding(control, await request(port, complete));
    bad = await request(port, parked);
    assert(bad.envelope.definition_version === 0, `changed ${field} was activated`);
    const recs = bad.intents.filter((i: AnyRow) => i.activity_name === "charge_payment");
    assert(recs.length === 1);
    const record = recs[0];
    assert(deepEqual(record, { ...charge, payload_json: raw, retry_profile: null }));
    const incident = bad.audit_log[bad.audit_log.length - 1];
    assert(incident.workflow_id === record.workflow_id);
    assert(incident.event_name === "legacy_input_blocked");
    assert(deepEqual(parseJsonStrict(incident.detail), { activity_name: "charge_payment", field: field ?? "amount_cents", contract_version: 1 }));
    await submit(port, "healthy-neighbour", false);
    await wait_for(port, "/workflows/order%3Ahealthy-neighbour", completed);
  });
  for (let i = 0; i < 2; i++) {
    await withDemo(candidate, db, {}, async (port: number) => {
      assert(deepEqual(await request(port, parked), bad));
    });
  }
}

export async function interrupted_start(
  old: string,
  candidate: string,
  db: string,
  caseName: string,
): Promise<void> {
  /** Observe the first durable request independently of the HTTP reply. */
  const legacy = caseName === "legacy_partial";
  const binary = legacy ? old : candidate;
  const order = {
    order_id: "first",
    customer_id: "trial",
    amount_cents: 12900,
    simulate_crash_on_charge: false,
  };
  await withDemo(binary, db, {}, async (port: number) => {
    await request(port, "/queues/inventory/pause", {});
  });
  if (caseName !== "lost_reply") {
    if (!isPgUrl(db)) {
      sql(
        db,
        "CREATE TRIGGER stop_order BEFORE INSERT ON intents BEGIN SELECT RAISE(ABORT,'stop order'); END",
      );
    } else {
      sql(
        db,
        "CREATE FUNCTION stop_order() RETURNS trigger LANGUAGE plpgsql AS $$ " +
          "BEGIN RAISE EXCEPTION 'stop order'; END $$; " +
          "CREATE TRIGGER stop_order BEFORE INSERT ON intents FOR EACH ROW EXECUTE FUNCTION stop_order()",
      );
    }
  }
  await withDemo(binary, db, {}, async (port: number) => {
    if (caseName === "lost_reply") {
      const socket = await sendRawHttpPost(port, "/orders", JSON.stringify(order));
      try {
        const deadline = performance.now() + 10_000;
        while (sqlScalarCount(db, "SELECT count(*) FROM intents WHERE workflow_id='order:first'") !== 1) {
          assert(performance.now() < deadline, "no durable start");
          await sleep(20);
        }
        // Close without reading the response.
      } finally {
        socket.destroy();
      }
    } else {
      const resp = await fetch(`http://127.0.0.1:${port}/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(order),
        signal: AbortSignal.timeout(10_000),
      });
      assert(resp.status >= 400, `expected >=400, got ${resp.status}`);
    }
  });
  if (caseName !== "lost_reply") {
    sql(
      db,
      !isPgUrl(db)
        ? "DROP TRIGGER stop_order"
        : "DROP TRIGGER stop_order ON intents; DROP FUNCTION stop_order()",
    );
  }
  const expectedMap: Record<string, number[]> = {
    lost_reply: [1, 2, 1],
    legacy_partial: [1, 1, 0],
    current_rollback: [0, 0, 0],
  };
  const expectedCounts = [...expectedMap[caseName], 0, 0];
  const countTables = ["workflows", "audit_log", "intents", "signals", "timers"];
  for (let i = 0; i < countTables.length; i++) {
    const actual = sqlScalarCount(
      db,
      `SELECT count(*) FROM ${countTables[i]} WHERE workflow_id='order:first'`,
    );
    assert(actual === expectedCounts[i], `${caseName} ${countTables[i]}: ${actual}`);
  }
  for (const first of [true, false, false]) {
    await withDemo(candidate, db, { upgrade: legacy && first }, async (port: number) => {
      const resp = await fetch(`http://127.0.0.1:${port}/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(order),
        signal: AbortSignal.timeout(10_000),
      });
      assert(resp.status === (legacy ? 409 : 201));
      if (!legacy) {
        const body = parseJsonStrict(await resp.text()) as AnyRow;
        assert(body.deduplicated === (caseName === "lost_reply" || !first));
      }
      for (const changed of [
        { ...order, amount_cents: 12901 },
        { ...order, customer_id: "another" },
      ]) {
        await request(port, "/orders", changed, 409, "");
      }
      const row = await request(port, "/workflows/order%3Afirst");
      const expectedVer = legacy ? 0 : 1;
      assert(row.envelope.revision === expectedVer && row.envelope.definition_version === expectedVer);
      assert(row.audit_log.length === (legacy ? 1 : 2));
      assert(row.intents.length === (legacy ? 0 : 1));
      if (!legacy) {
        const intent = row.intents[0];
        assert(intent.attempt === 0 && intent.status === "Pending");
        assert((parseJsonStrict(intent.payload_json) as AnyRow).amount_cents === 12900);
      }
    });
  }
}

export async function admission(candidate: string, db: string): Promise<void> {
  /** Hold the startup lock past its deadline. No DDL or partial file is allowed. */
  const lockPath = join(dirname(db), `.${basename(db)}.flatline-init.lock`);
  const fd = openSync(lockPath, "wx");
  try {
    acquireExclusiveFileLock(fd);
    const env = cleanDemoEnv();
    const started = performance.now();
    const result = Bun.spawnSync([candidate, "--port", "0", "--sqlite", db], {
      env,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 15_000,
    });
    const stderr = result.stderr.toString();
    assert(
      result.exitCode === 1 && stderr.includes("timed out waiting for journal startup"),
      stderr,
    );
    assert(performance.now() - started >= 4_950 && !existsSync(db));
  } finally {
    closeSync(fd);
  }
  for (const path of [db, join(dirname(db), "new", "nested", "journal.db")]) {
    await withDemo(candidate, path, {}, async (port: number) => {
      assert(deepEqual((await request(port, "/intents/unknown-outcomes")).items, []));
    });
  }
}

export async function race(old: string, candidate: string, db: string): Promise<void> {
  await withDemo(old, db, {}, async () => {});
  // A same-named incompatible index survives CREATE INDEX IF NOT EXISTS.
  // Both initialisers must refuse it and leave the old journal untouched.
  sql(db, "DROP INDEX idx_timers_due");
  sql(db, "CREATE INDEX idx_timers_due ON timers (status)");
  await Promise.all([
    refuse(candidate, db, "idx_timers_due", true),
    refuse(candidate, db, "idx_timers_due", true),
  ]);
  sql(db, "DROP INDEX idx_timers_due");
  const start = new AsyncBarrier(2);
  const opened = new AsyncBarrier(2);

  async function migrate(): Promise<void> {
    await start.wait(20_000);
    await withDemo(candidate, db, { upgrade: true }, async (port: number) => {
      await opened.wait(20_000);
      assert(deepEqual((await request(port, "/intents/unknown-outcomes")).items, []));
    });
  }

  await Promise.all([migrate(), migrate()]);
  for (let i = 0; i < 2; i++) {
    await withDemo(candidate, db, {}, async (port: number) => {
      assert(deepEqual((await request(port, "/intents/unknown-outcomes")).items, []));
    });
  }
}
