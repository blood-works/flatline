#!/usr/bin/env bun
/** Exercise transactional DDL against real, isolated v1 journals on both stores. */
import { Database } from "bun:sqlite";
import assert from "node:assert";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, openSync } from "node:fs";
import { createConnection } from "node:net";
import { basename, dirname, join, resolve } from "node:path";

import { canonical, parseJsonStrict } from "../verdicts/history-verdict.ts";
import {
  type AnyRow,
  cleanDemoEnv,
  COMPLETE,
  completed,
  deepEqual,
  isPgUrl,
  normalizeRow,
  normalizeTuple,
  PARKED,
  request,
  resolve_and_reopen,
  runSyncChecked,
  sleep,
  sqliteBackup,
  submit,
  verify_binding,
  wait_for,
  withDemo,
  withPostgres,
  withTempDir,
  acquireExclusiveFileLock,
} from "./test-journal-upgrade.ts";

export const COLUMNS: ReadonlyArray<readonly [string, string]> = [
  ["workflows", "definition_version"],
  ["workflows", "request_identity"],
  ["barriers", "required_children_json"],
  ["intents", "retry_profile_json"],
  ["workflows", "closure"],
  ["signals", "claim_generation"],
  ["signals", "claimed_at_ns"],
  ["signals", "processed_by"],
];

export const TABLES = [
  "schema_meta",
  "workflows",
  "intents",
  "timers",
  "signals",
  "barriers",
  "barrier_children",
  "queues",
  "audit_log",
] as const;

export const complete = COMPLETE;
export const parked = PARKED;

export interface ProtocolArgs {
  old: string;
  candidate: string;
  pg_port: number;
}

class AsyncBarrier {
  private arrived = 0;
  private waiters: Array<() => void> = [];

  constructor(private readonly parties: number) {}

  async wait(timeoutMs = 20_000): Promise<void> {
    this.arrived += 1;
    if (this.arrived >= this.parties) {
      const list = this.waiters;
      this.waiters = [];
      for (const fn of list) fn();
      return;
    }
    await new Promise<void>((resolvePromise, rejectPromise) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        rejectPromise(new Error("barrier timeout"));
      }, timeoutMs);
      this.waiters.push(() => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolvePromise();
      });
    });
  }
}

export function pg_args(db: string): string[] {
  const url = new URL(db);
  assert(
    url.hostname === "127.0.0.1" && url.pathname.startsWith("/flatline_upgrade_"),
    `unexpected pg url: ${db}`,
  );
  return ["-w", "-h", "127.0.0.1", "-p", String(url.port), "-U", "postgres", "-d", url.pathname.slice(1)];
}

export function pgEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) env[k] = v;
  }
  env.PGSSLMODE = "disable";
  return env;
}

export function sql(db: string, query: string): string | unknown[][] {
  if (!isPgUrl(db)) {
    const conn = new Database(db, { safeIntegers: true });
    try {
      conn.exec("PRAGMA busy_timeout = 5000;");
      return conn.query(query).values().map(normalizeTuple);
    } finally {
      conn.close();
    }
  }
  return runSyncChecked(["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", ...pg_args(db), "-c", query], {
    env: pgEnv(),
  });
}

export function snapshot(db: string): string[] | string {
  if (!isPgUrl(db)) {
    const conn = new Database(db, { safeIntegers: true });
    try {
      conn.exec("PRAGMA busy_timeout = 5000;");
      const dump: string[] = [];
      const schemaRows = conn
        .query("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name")
        .values()
        .map(normalizeTuple);
      for (const row of schemaRows) {
        dump.push(`SCHEMA:${canonical(row)}`);
      }
      const tableRows = conn
        .query("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .values();
      for (const [name] of tableRows) {
        const t = String(name);
        const rows = conn
          .query(`SELECT * FROM "${t.replaceAll('"', '""')}"`)
          .all()
          .map((r) => canonical(normalizeRow(r as Record<string, unknown>)))
          .sort();
        for (const r of rows) {
          dump.push(`ROW:${t}:${r}`);
        }
      }
      return dump.sort();
    } finally {
      conn.close();
    }
  }
  // Include columns, types, defaults, indexes and all logical rows, without
  // pg_dump timestamps, object identifiers or a per-dump random restrict key.
  const queries = [
    "SELECT table_name,column_name,data_type,column_default,is_nullable " +
      "FROM information_schema.columns WHERE table_schema='public' ORDER BY 1,2",
    "SELECT indexdef FROM pg_indexes WHERE schemaname='public' ORDER BY 1",
    ...TABLES.map((table) => `SELECT row_to_json(t)::text FROM ${table} t ORDER BY 1`),
  ];
  return sql(db, queries.join(";")) as string;
}

export async function refuse(
  candidate: string,
  db: string,
  diagnostic: string,
  offline = false,
): Promise<void> {
  const before = snapshot(db);
  const command = [candidate, "--port", "0"];
  const env = cleanDemoEnv();
  if (offline) command.push("--upgrade-v1-offline");
  if (!isPgUrl(db)) {
    command.push("--sqlite", db);
  } else {
    env.FLATLINE_PG_URL = db;
  }
  const proc = Bun.spawn(command, { env, stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => {
    try {
      proc.kill("SIGKILL");
    } catch {
      // ignore
    }
  }, 15_000);
  const [exitCode, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
  clearTimeout(timer);
  assert(exitCode === 1 && stderr.includes(diagnostic), stderr);
  assert(deepEqual(before, snapshot(db)), "refused open modified the journal");
}

function copyDb(src: string, dst: string): void {
  if (!isPgUrl(src)) {
    sqliteBackup(src, dst);
  } else {
    // PostgreSQL 17+ dump clients emit this session setting even when
    // targeting PostgreSQL 16, which does not recognise it.
    let dump = runSyncChecked(["pg_dump", ...pg_args(src)], { env: pgEnv() });
    dump = dump.replace("\nSET transaction_timeout = 0;\n", "\n");
    runSyncChecked(["psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", ...pg_args(dst)], {
      env: pgEnv(),
      input: dump,
    });
  }
}

function sendRawHttpPost(port: number, path: string, body: string): Promise<ReturnType<typeof createConnection>> {
  return new Promise((resolvePromise, rejectPromise) => {
    const socket = createConnection({ host: "127.0.0.1", port }, () => {
      const payload =
        `POST ${path} HTTP/1.1\r\n` +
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

function sqlScalarCount(db: string, query: string): number {
  const res = sql(db, query);
  if (typeof res === "string") return Number.parseInt(res.trim(), 10);
  return Number((res[0] as unknown[])[0]);
}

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

export async function pending_charges(old: string, candidate: string, db: string): Promise<void> {
  /** Only the intact never-claimed charge is eligible after releasing the queue. */
  const cases = [
    "order_id",
    "amount_cents",
    "customer_id",
    "reservation_id",
    "simulate_crash_on_charge",
    "missing_receipt",
    "control",
  ] as const;
  const paths: Record<string, string> = {};
  for (const c of cases) paths[c] = `/workflows/order%3Aheld-${c}`;
  const originals: Record<string, AnyRow> = {};
  await withDemo(old, db, {}, async (port: number) => {
    await request(port, "/queues/payments/pause", {});
    for (const c of cases) {
      await submit(port, `held-${c}`, false);
    }
    for (const c of cases) {
      const detail = await wait_for(port, paths[c], (d) =>
        d.intents.some((i: AnyRow) => i.activity_name === "charge_payment"),
      );
      const charges = detail.intents.filter((i: AnyRow) => i.activity_name === "charge_payment");
      assert(charges.length === 1);
      const charge = charges[0];
      assert(charge.attempt === 0 && charge.status === "Pending");
      originals[c] = charge;
    }
  });
  for (const c of cases.slice(0, -1)) {
    const target = `workflow_id='order:held-${c}'`;
    if (c === "missing_receipt") {
      sql(db, `DELETE FROM audit_log WHERE ${target} AND kind='ActivityCompleted'`);
    } else {
      const payload = parseJsonStrict(originals[c].payload_json) as AnyRow;
      payload[c] =
        c === "amount_cents" ? 12901 : c === "simulate_crash_on_charge" ? true : "foreign";
      const raw = canonical(payload);
      assert(!raw.includes("'"));
      originals[c] = { ...originals[c], payload_json: raw };
      sql(
        db,
        `UPDATE intents SET payload_json='${raw}' WHERE ${target} AND activity_name='charge_payment'`,
      );
    }
  }
  const blocked: Record<string, AnyRow> = {};
  for (const first of [true, false, false]) {
    await withDemo(candidate, db, { upgrade: first }, async (port: number) => {
      if (first) {
        await request(port, "/queues/payments/resume", {});
      }
      const healthy = await wait_for(port, paths.control, completed);
      assert((parseJsonStrict(healthy.envelope.state_json) as AnyRow).payment_id === "pay-held-control");
      for (const c of cases.slice(0, -1)) {
        const order = await request(port, paths[c]);
        assert(order.envelope.definition_version === 0, `activated inconsistent ${c}`);
        const charges = order.intents.filter((i: AnyRow) => i.activity_name === "charge_payment");
        assert(charges.length === 1);
        assert(deepEqual(charges[0], { ...originals[c], retry_profile: null }));
        const entries = order.audit_log.filter(
          (e: AnyRow) => e.event_name === "legacy_input_blocked",
        );
        assert(entries.length === 1);
        const field = c === "missing_receipt" ? "audit_log.receipt" : c;
        assert((parseJsonStrict(entries[0].detail) as AnyRow).field === field);
        if (!blocked[c]) blocked[c] = order;
        assert(deepEqual(blocked[c], order));
      }
    });
  }
}

export async function inconsistent_history(
  old: string,
  candidate: string,
  db: string,
): Promise<void> {
  /** An otherwise decodable audit entry attributes the charge to a different order. */
  let control: AnyRow = {};
  let original: AnyRow = {};
  await withDemo(old, db, { seed: true }, async (port: number) => {
    control = await wait_for(port, complete, completed);
    original = await wait_for(
      port,
      parked,
      (d) => (parseJsonStrict(d.envelope.state_json) as AnyRow).unknown_charge_key,
    );
  });
  const chargeList = original.intents.filter((i: AnyRow) => i.activity_name === "charge_payment");
  const otherList = control.intents.filter((i: AnyRow) => i.activity_name === "charge_payment");
  assert(chargeList.length === 1 && otherList.length === 1);
  const charge = chargeList[0];
  const other = otherList[0];
  const receiptList = original.audit_log.filter(
    (a: AnyRow) =>
      a.idempotency_key === charge.idempotency_key && a.kind === "ActivityUnknownOutcome",
  );
  assert(receiptList.length === 1);
  const receipt = receiptList[0];
  const wrongKey = other.idempotency_key;
  assert(wrongKey !== charge.idempotency_key && !wrongKey.includes("'"));
  sql(
    db,
    `UPDATE audit_log SET idempotency_key='${wrongKey}' WHERE workflow_id='order:demo-crash-1' ` +
      "AND kind='ActivityUnknownOutcome'",
  );
  receipt.idempotency_key = wrongKey;
  for (const first of [true, false, false]) {
    await withDemo(candidate, db, { upgrade: first }, async (port: number) => {
      verify_binding(control, await request(port, complete));
      const bad = await request(port, parked);
      assert(bad.envelope.definition_version === 0, "contradictory history was activated");
      assert(bad.envelope.state_json === original.envelope.state_json);
      assert(deepEqual(bad.audit_log.slice(0, -1), original.audit_log));
      const incident = bad.audit_log[bad.audit_log.length - 1];
      assert(incident.event_name === "legacy_input_blocked");
      assert((parseJsonStrict(incident.detail) as AnyRow).field === "audit_log.idempotency_key");
      assert(!incident.detail.includes(wrongKey));
      const retained = bad.intents.filter((i: AnyRow) => i.activity_name === "charge_payment");
      assert(retained.length === 1);
      assert(deepEqual(retained[0], { ...charge, retry_profile: null }));
    });
  }
}

export async function parked_evidence(old: string, candidate: string, db: string): Promise<void> {
  /** Valid types still need a matching key, review event and absent success result. */
  const fields: Record<string, string> = {
    foreign_key: "unknown_charge_key",
    missing_event: "audit_log.receipt",
    stale_result: "output_json",
  };
  const records: Record<string, [AnyRow, AnyRow]> = {};
  await withDemo(old, db, {}, async (port: number) => {
    for (const c of Object.keys(fields)) {
      await submit(port, c, true);
    }
    for (const c of Object.keys(fields)) {
      const item = await wait_for(
        port,
        `/workflows/order%3A${c}`,
        (d) => (parseJsonStrict(d.envelope.state_json) as AnyRow).unknown_charge_key,
      );
      const charges = item.intents.filter((i: AnyRow) => i.activity_name === "charge_payment");
      assert(charges.length === 1);
      records[c] = [charges[0], parseJsonStrict(item.envelope.state_json) as AnyRow];
    }
  });
  records.foreign_key[1].unknown_charge_key = records.missing_event[0].idempotency_key;
  const stateRaw = canonical(records.foreign_key[1]).replaceAll("'", "''");
  sql(db, `UPDATE workflows SET state_json='${stateRaw}' WHERE workflow_id='order:foreign_key'`);
  sql(
    db,
    "DELETE FROM audit_log WHERE workflow_id='order:missing_event' AND kind='ActivityUnknownOutcome'",
  );
  records.stale_result[0].output_json = '{"payment_id":"other-receipt"}';
  sql(
    db,
    `UPDATE intents SET output_json='{"payment_id":"other-receipt"}' ` +
      "WHERE workflow_id='order:stale_result' AND activity_name='charge_payment'",
  );
  for (const first of [true, false, false]) {
    await withDemo(candidate, db, { upgrade: first }, async (port: number) => {
      for (const [c, [charge, state]] of Object.entries(records)) {
        const item = await request(port, `/workflows/order%3A${c}`);
        assert(item.envelope.definition_version === 0);
        assert(deepEqual(parseJsonStrict(item.envelope.state_json), state));
        const retained = item.intents.filter((i: AnyRow) => i.activity_name === "charge_payment");
        assert(retained.length === 1);
        assert(deepEqual(retained[0], { ...charge, retry_profile: null }));
        assert(retained[0].status === "UnknownOutcome" && retained[0].attempt === 1);
        const diagnostics = item.audit_log.filter(
          (e: AnyRow) => e.event_name === "legacy_input_blocked",
        );
        assert(diagnostics.length === 1);
        assert((parseJsonStrict(diagnostics[0].detail) as AnyRow).field === fields[c]);
      }
    });
  }
}

export async function receipt_delivery(old: string, candidate: string, db: string): Promise<void> {
  /** Hold real historical notifications between activity settlement and delivery. */
  await withDemo(old, db, {}, async () => {});
  if (!isPgUrl(db)) {
    // Suppress the historical pump without aborting its other queues.
    // Restore the pristine outbox rows before opening the candidate.
    sql(db, "CREATE TABLE held_charge AS SELECT * FROM signals WHERE 0");
    sql(
      db,
      "CREATE TRIGGER wait_charge AFTER INSERT ON signals WHEN NEW.payload_json LIKE '%charge_payment%' " +
        "BEGIN INSERT INTO held_charge SELECT * FROM signals WHERE signal_id=NEW.signal_id; " +
        "DELETE FROM signals WHERE signal_id=NEW.signal_id; END",
    );
  } else {
    sql(
      db,
      "CREATE FUNCTION wait_charge() RETURNS trigger LANGUAGE plpgsql AS $$ " +
        "BEGIN RETURN NULL; END $$; " +
        "CREATE TRIGGER wait_charge BEFORE UPDATE ON signals FOR EACH ROW " +
        "WHEN (OLD.payload_json LIKE '%charge_payment%') EXECUTE FUNCTION wait_charge()",
    );
  }
  const cases = ["control", "changed", "missing", "attempt", "spacing"] as const;
  const paths: Record<string, string> = {};
  for (const c of cases) paths[c] = `/workflows/order%3Areceipt-${c}`;
  const settled: Record<string, AnyRow> = {};
  await withDemo(old, db, {}, async (port: number) => {
    await request(port, "/queues/payments/pause", {});
    for (const c of cases) {
      await submit(port, `receipt-${c}`, false);
      await wait_for(port, paths[c], (d) =>
        d.intents.some((i: AnyRow) => i.activity_name === "charge_payment"),
      );
    }
    await request(port, "/queues/payments/resume", {});
    for (const c of cases) {
      const original = await wait_for(port, paths[c], (d) =>
        d.intents.some(
          (i: AnyRow) => i.activity_name === "charge_payment" && i.status === "Succeeded",
        ),
      );
      assert(original.envelope.status_tag === "Charging");
      const charges = original.intents.filter((i: AnyRow) => i.activity_name === "charge_payment");
      assert(charges.length === 1);
      settled[c] = charges[0];
    }
  });
  sql(
    db,
    !isPgUrl(db)
      ? "DROP TRIGGER wait_charge"
      : "DROP TRIGGER wait_charge ON signals; DROP FUNCTION wait_charge()",
  );
  if (!isPgUrl(db)) {
    assert(deepEqual(sql(db, "SELECT count(*) FROM held_charge"), [[cases.length]]));
    sql(db, "INSERT INTO signals SELECT * FROM held_charge");
    sql(db, "DROP TABLE held_charge");
  }

  function cell(caseName: string, column: string): string {
    const raw = sql(
      db,
      `SELECT ${column} FROM signals WHERE workflow_id='order:receipt-${caseName}' ` +
        "AND payload_json LIKE '%charge_payment%'",
    );
    if (typeof raw === "string") return raw.trim();
    assert(raw.length === 1 && raw[0].length === 1);
    return String(raw[0][0]);
  }

  for (const c of cases) {
    assert(cell(c, "status") === "Pending");
    const sig = parseJsonStrict(cell(c, "payload_json")) as AnyRow;
    assert(sig.output_json === settled[c].output_json);
    if (c !== "control") {
      if (c === "attempt") {
        sig.attempt = Number(sig.attempt) + 1;
      } else if (c === "spacing") {
        sig.output_json = `${sig.output_json} `;
      } else {
        sig.output_json = c === "missing" ? "{}" : '{"payment_id":"different-receipt"}';
      }
      const raw = canonical(sig).replaceAll("'", "''");
      sql(
        db,
        `UPDATE signals SET payload_json='${raw}' WHERE workflow_id='order:receipt-${c}' ` +
          "AND payload_json LIKE '%charge_payment%'",
      );
    }
  }
  for (const first of [true, false, false]) {
    await withDemo(candidate, db, { upgrade: first }, async (port: number) => {
      for (const c of cases) {
        const row = await wait_for(
          port,
          paths[c],
          (d) => completed(d) || d.audit_log.some((a: AnyRow) => a.kind === "SignalParked"),
        );
        const savedList = row.intents.filter((i: AnyRow) => i.activity_name === "charge_payment");
        assert(savedList.length === 1);
        const saved = savedList[0];
        assert(deepEqual(saved, { ...settled[c], retry_profile: null }));
        const shipped = row.intents
          .filter((i: AnyRow) => i.activity_name === "ship_order")
          .map((i: AnyRow) => (parseJsonStrict(i.payload_json) as AnyRow).payment_id);
        if (c === "control") {
          assert(deepEqual(shipped, ["pay-receipt-control"]) && cell(c, "status") === "Processed");
          continue;
        }
        assert(shipped.length === 0 && row.envelope.status_tag === "Charging");
        assert(!(parseJsonStrict(row.envelope.state_json) as AnyRow).payment_id);
        assert(cell(c, "status") === "Parked");
        const parkedLogs = row.audit_log.filter((a: AnyRow) => a.kind === "SignalParked");
        assert(parkedLogs.length === 1);
        const audit = parkedLogs[0];
        assert(audit.event_name === "activity.succeeded");
        const reason = parseJsonStrict(audit.detail) as AnyRow;
        assert(reason.signal_id === cell(c, "signal_id"));
        assert(reason.expected_attempt === saved.attempt && saved.attempt === 1);
        assert(!audit.detail.includes("different-receipt"));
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

export async function verify_protocol(args: ProtocolArgs, root: string | null): Promise<void> {
  const backend = root !== null ? "sqlite" : "pg";

  async function withDatabase<T>(name: string, fn: (db: string) => Promise<T>): Promise<T> {
    if (root !== null) return await fn(join(root, `${name}.db`));
    return await withPostgres(args.pg_port, fn);
  }

  function passed(name: string): void {
    console.log(JSON.stringify({ engine: backend, case: name }));
  }

  await withDatabase("journal", async (db) => {
    await withDatabase("backup", async (backup) => {
      await exercise(args.old, args.candidate, db, backup);
    });
  });
  passed("exercise");
  for (const field of [null, "amount_cents", "order_id"]) {
    const label = field === null ? "None" : field;
    await withDatabase(`incompatible-${label}`, async (db) => {
      await incompatible_input(args.old, args.candidate, db, field);
    });
    passed(`incompatible-${label}`);
  }
  for (const probe of [inconsistent_history, pending_charges, parked_evidence, receipt_delivery]) {
    await withDatabase(probe.name, async (db) => {
      await probe(args.old, args.candidate, db);
    });
    passed(probe.name);
  }
  for (const caseName of ["lost_reply", "current_rollback", "legacy_partial"]) {
    await withDatabase(caseName, async (db) => {
      await interrupted_start(args.old, args.candidate, db, caseName);
    });
    passed(caseName);
  }
  if (root !== null) {
    await admission(args.candidate, join(root, "admission.db"));
    passed("admission");
  }
  await withDatabase("race", async (db) => {
    await race(args.old, args.candidate, db);
    passed("race");
    if (root === null) {
      await worker_role(args.candidate, db);
      passed("worker_role");
    }
  });
}

function parseProtocolArgs(argv: string[]): ProtocolArgs {
  const positional: string[] = [];
  let pgPort: number | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: bun verify/upgrades/definition-protocol.ts <old> <candidate> --pg-port PORT",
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
    throw new Error("Expected <old> <candidate> --pg-port PORT");
  }
  return {
    old: resolve(positional[0]),
    candidate: resolve(positional[1]),
    pg_port: pgPort,
  };
}

if (import.meta.main) {
  const args = parseProtocolArgs(process.argv.slice(2));
  assert(runSyncChecked([args.old, "--version"]).trim() === "0.1.0");
  assert(runSyncChecked([args.candidate, "--version"]).trim() === "0.1.1");
  await withTempDir(async (folder) => {
    await verify_protocol(args, folder);
  });
  await verify_protocol(args, null);
}
