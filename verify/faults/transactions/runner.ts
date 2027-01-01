/** Fault-injecting SQLite/PostgreSQL journal trial controller. */
import { Database } from "bun:sqlite";
import assert from "node:assert";
import { join } from "node:path";

import { canonical, parseJsonStrict } from "../../verdicts/history-verdict.ts";
import {
  type AnyRow,
  BufferedProcess,
  deepEqual,
  normalizeRow,
  runSyncChecked,
} from "../../upgrades/test-journal-upgrade.ts";
import { type HoldFn, type StateRows, type TrialLike } from "../fault_operations.ts";
import { Expected, STEPS, TABLES, unpack } from "./expected.ts";

export class Trial implements TrialLike {
  folder: string;
  binary: string;
  url: string | null;
  armed = false;
  env: Record<string, string>;

  constructor(folder: string, binary: string, url: string | null = null) {
    this.folder = folder;
    this.binary = binary;
    this.url = url;
    this.env = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v === undefined) continue;
      if (k.startsWith("PG") || k.startsWith("FAULT_") || k.startsWith("FLATLINE_")) continue;
      this.env[k] = v;
    }
    if (url) {
      this.env.FLATLINE_PG_URL = url;
    }
  }

  clone(): Trial {
    const copy = new Trial(this.folder, this.binary, this.url);
    copy.armed = this.armed;
    copy.env = { ...this.env };
    return copy;
  }

  psql(statement: string): string {
    assert(this.url !== null);
    const target = new URL(this.url);
    const env: Record<string, string> = {
      ...this.env,
      PGPASSWORD: process.env.PGPASSWORD ?? "",
      PGSSLMODE: "disable",
    };
    return runSyncChecked(
      [
        "psql",
        "-X",
        "-qAtw",
        "-v",
        "ON_ERROR_STOP=1",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
        "-p",
        String(target.port),
        "-d",
        target.pathname.slice(1),
      ],
      { env, input: statement, timeoutMs: 20_000 },
    ).trim();
  }

  setup(): void {
    this.armed = true;
    let schema = `CREATE TABLE fault_at(n INTEGER NOT NULL);
        INSERT INTO fault_at VALUES(0);
        CREATE TABLE fault_log(w TEXT NOT NULL);
        `;
    if (this.url) {
      schema += `
            CREATE FUNCTION fault_write() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                INSERT INTO fault_log VALUES(TG_TABLE_NAME);
                IF (SELECT count(*) FROM fault_log) = (SELECT n FROM fault_at) THEN
                    RAISE EXCEPTION 'fault-probe';
                END IF;
                RETURN NEW;
            END;
            $$;
            `;
      for (const table of TABLES) {
        schema += `CREATE TRIGGER cut AFTER INSERT OR UPDATE OR DELETE ON ${table}
                              FOR EACH ROW EXECUTE FUNCTION fault_write();`;
      }
      this.psql(schema);
    } else {
      for (const table of TABLES) {
        for (const op of ["INSERT", "UPDATE", "DELETE"]) {
          schema += `
                    CREATE TRIGGER cut_${table}_${op} AFTER ${op} ON ${table} BEGIN
                        INSERT INTO fault_log VALUES('${table}');
                        SELECT CASE WHEN (SELECT count(*) FROM fault_log) = (SELECT n FROM fault_at)
                            THEN RAISE(ABORT,'fault-probe') END;
                    END;`;
        }
      }
      const db = new Database(join(this.folder, "journal.db"), { safeIntegers: true });
      try {
        db.exec("PRAGMA busy_timeout = 5000;");
        db.exec(schema);
      } finally {
        db.close();
      }
    }
  }

  state(stop: number | null = null): StateRows {
    const arm = stop === null ? "" : `DELETE FROM fault_log; UPDATE fault_at SET n=${stop};`;
    const tables: readonly string[] = this.armed ? [...TABLES, "fault_log"] : TABLES;
    let rows: StateRows;
    if (this.url) {
      const query = tables
        .map((name) => `'${name}',(SELECT coalesce(json_agg(t), '[]') FROM ${name} t)`)
        .join(",");
      rows = parseJsonStrict(this.psql(`${arm}SELECT json_build_object(${query});`)) as StateRows;
    } else {
      const db = new Database(join(this.folder, "journal.db"), { safeIntegers: true });
      try {
        db.exec("PRAGMA busy_timeout = 5000;");
        if (arm) db.exec(arm);
        rows = {};
        for (const name of tables) {
          rows[name] = db
            .query(`SELECT * FROM ${name}`)
            .all()
            .map((r) => normalizeRow(r as Record<string, unknown>));
        }
      } finally {
        db.close();
      }
    }
    for (const table of Object.values(rows)) {
      table.sort((a, b) => {
        const sa = canonical(a);
        const sb = canonical(b);
        return sa < sb ? -1 : sa > sb ? 1 : 0;
      });
    }
    return rows;
  }

  read(): string {
    const out = runSyncChecked([this.binary], {
      env: { ...this.env, FAULT_STEP: "read" },
      cwd: this.folder,
      timeoutMs: 30_000,
    });
    assert(out.startsWith("READ "), out);
    return out;
  }

  async hold<T>(step: string, fn: HoldFn<T>): Promise<T> {
    // stdout carries a private supervisor marker. The caller never gets a reply.
    const child = new BufferedProcess([this.binary], {
      env: { ...this.env, FAULT_STEP: step },
      cwd: this.folder,
      stdin: "pipe",
    });
    let result: T;
    try {
      const marker = (await child.readLine(30_000)).trim();
      assert(Boolean(marker) && child.isAlive(), `${step}: ${marker}`);
      result = await fn(marker);
    } finally {
      await child.killAndWait(10_000);
    }
    assert(child.signalCode === "SIGKILL", `${step}: ${child.signalCode}`);
    return result;
  }

  async kill(step: string): Promise<string> {
    return await this.hold(step, (marker) => marker);
  }

  remember_approval(rows: StateRows, key: string): void {
    // Simulate a caller that lost its reply. Read only persisted evidence.
    const claims = unpack(rows.signals).filter((r) => r.signal_id === key);
    assert(claims.length === 1);
    const claim = claims[0];
    assert(claim.status === "InFlight");
    this.env.FAULT_APPROVAL = canonical(claim);
  }

  async reopen_twice(step: string): Promise<StateRows> {
    const first = this.read();
    const after = this.state();
    assert(first === this.read() && deepEqual(after, this.state()), `${step}: second reopen`);
    return after;
  }

  async run(legacy: string | null = null): Promise<Record<string, unknown>> {
    const expected = new Expected();
    let steps: readonly string[] = STEPS;
    if (legacy) {
      // Resume a partially completed 0.1.0 batch, including a stale
      // approval, two overdue timers and a failed child awaiting replay.
      await this.historical(legacy, expected);
      steps = [
        "migrate",
        "stale",
        "claim",
        "ack",
        "timers",
        "catchup",
        "duplicate",
        "conflict",
        "complete",
        "replay",
        "take-ship",
        "sent",
        "converge",
        "conflict",
      ];
    } else {
      this.read();
    }
    this.setup();
    let previous = this.state();
    const cuts: Record<string, number> = {};
    let kills = 0;
    for (let index = 0; index < steps.length; index++) {
      const step = steps[index];
      let reached = false;
      for (let stop = 1; stop < 40; stop++) {
        const before = this.state(stop);
        assert(deepEqual(before, previous), step);
        const marker = await this.kill(step);
        kills += 1;
        const after = await this.reopen_twice(step);
        if (marker.startsWith("BACKEND")) {
          // bsqlite 0.0.28 reports RAISE(ABORT) as a generic constraint.
          // The successful run must observe exactly this many writes.
          assert(
            this.url ? marker.includes("fault-probe") : marker === "BACKEND Error.Constraint",
            marker,
          );
          assert(deepEqual(before, after), `${step} stop=${stop} partial write: ${canonical(after)}`);
          continue;
        }
        if (step === "conflict" || step === "stale") {
          assert(marker.startsWith("INVALID ") && deepEqual(before, after), `${step}: ${marker}`);
        } else {
          assert(marker === "COMMIT", `${step}: ${marker}`);
        }
        if (step === "claim") {
          this.remember_approval(after, legacy ? "recheck" : "approval");
        }
        if (step === "duplicate") {
          assert(deepEqual(before, after), `${step} stop=${stop}`);
        }
        assert(after.fault_log.length === stop - 1, `${step} stop=${stop} log=${after.fault_log.length}`);
        assert((stop === 1) === (step === "conflict" || step === "stale" || step === "duplicate"));
        expected.step(step);
        expected.verify(after);
        cuts[`${index}-${step}`] = stop - 1;
        after.fault_log = [];
        previous = after;
        reached = true;
        break;
      }
      if (!reached) {
        throw new Error(`${step} never reached commit`);
      }
    }
    const injected = Object.values(cuts).reduce((acc, n) => acc + n, 0);
    return { injected, kills, reopens: 2 * kills, cuts };
  }

  async historical(legacy: string, expected: Expected): Promise<void> {
    const current = this.binary;
    this.binary = legacy;
    let before: StateRows = {};
    for (const step of [
      "create",
      "schedule",
      "send",
      "claim",
      "advance",
      "resend",
      "claim",
      "take-charge",
      "paid",
      "partial",
      "take-ship",
      "dead",
    ]) {
      assert((await this.kill(step)) === "COMMIT", step);
      expected.step(step);
      before = await this.reopen_twice(step);
      expected.verify(before);
      if (step === "claim" && !Object.prototype.hasOwnProperty.call(expected.signals, "recheck")) {
        this.remember_approval(before, "approval");
      }
    }
    const after = await this.import_journal(current, before);
    expected.verify(after);
    this.remember_approval(after, "recheck");
    const stale = parseJsonStrict(this.env.FAULT_APPROVAL) as AnyRow;
    assert(stale.claim_generation === 0 && stale.claimed_at_ns === 0);
  }

  async import_journal(current: string, before: StateRows): Promise<StateRows> {
    this.binary = current;
    // The legacy process is gone and these databases have no other clients.
    this.env.FAULT_UPGRADE = "isolated";
    this.read();
    delete this.env.FAULT_UPGRADE;
    const after = await this.reopen_twice("upgrade");
    assert(after.workflows[0].definition_version === 0);
    for (const table of TABLES) {
      // Preserve all pre-existing fields. A schema upgrade may add columns.
      const oldRows = before[table];
      const fields = oldRows.length > 0 ? Object.keys(oldRows[0]) : [];
      const newRows = after[table]
        .map((r) => {
          const subset: AnyRow = {};
          for (const k of fields) subset[k] = r[k];
          return subset;
        })
        .sort((a, b) => {
          const sa = canonical(a);
          const sb = canonical(b);
          return sa < sb ? -1 : sa > sb ? 1 : 0;
        });
      assert(deepEqual(oldRows, newRows), table);
    }
    return after;
  }
}
