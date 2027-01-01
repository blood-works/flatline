/** FL-38 local rehearsal and offline inventory verification.
 * Runs all fl38-inventory negative controls offline via `bun test verify/cluster/fl38.test.ts`.
 * Set `FL38_BUILDS=/path/to/builds` (containing old-demo, new-demo, v1-demo, v2-demo)
 * to also run the live mixed-release binary tests.
 */
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  cleanDemoEnv,
  COMPLETE,
  completed,
  copyDb,
  dbSnapshot,
  deepEqual,
  httpRequest,
  PARKED,
  refuseOpen,
  RESOLVE,
  sqlExec,
  submitOrder,
  verifyBinding,
  waitFor,
  withDemo,
} from "./cluster-harness.ts";
import {
  backupDigest,
  BIAS,
  checkRetirement,
  discrepancies,
  type HandlerId,
  inventory,
  type Summary,
} from "./fl38-inventory.ts";

const HANDLER: HandlerId = ["order.fulfillment", 1];
const CLEAR: Summary = { handler: HANDLER, phase: "drained", claims: [], retained: [] };
const HELD = "/workflows/order%3Aheld";
const QUEUED = "/workflows/order%3Aqueued";
const PEER = "/workflows/order%3Apeer";

const BUILDS = process.env.FL38_BUILDS ? resolve(process.env.FL38_BUILDS) : null;

if (BUILDS) {
  for (const name of ["old", "new", "v1", "v2"] as const) {
    const proc = Bun.spawnSync([join(BUILDS, `${name}-demo`), "--version"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const version = proc.stdout.toString("utf8").trim();
    const expected = name === "old" ? "0.1.0" : "0.1.1";
    if (proc.exitCode !== 0 || version !== expected) {
      throw new Error(`Invalid FL38 build ${name}: expected ${expected}, got ${version}`);
    }
  }
}

/** Seed a schema-v2 SQLite database matching packages/stores/sqlite/schema.blood + protocol.blood. */
function seedOfflineV2CompletedOrder(dbPath: string): void {
  const negBias = (-BIAS).toString();
  const db = new Database(dbPath);
  try {
    db.run(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE schema_meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
      INSERT INTO schema_meta VALUES
        ('schema_version','2'),('reader_version','2'),('writer_version','2'),
        ('active_protocol','2'),('migration_state','active');

      CREATE TABLE workflows (
        workflow_id TEXT PRIMARY KEY NOT NULL,
        workflow_type TEXT NOT NULL DEFAULT '',
        parent_workflow_id TEXT NOT NULL DEFAULT '',
        barrier_id TEXT NOT NULL DEFAULT '',
        dedupe_key TEXT UNIQUE,
        status_tag TEXT NOT NULL DEFAULT '',
        schema_version INTEGER NOT NULL,
        revision INTEGER NOT NULL,
        state_json TEXT NOT NULL,
        created_at_ns INTEGER NOT NULL,
        updated_at_ns INTEGER NOT NULL,
        definition_version INTEGER NOT NULL DEFAULT 0,
        request_identity TEXT NOT NULL DEFAULT '',
        closure TEXT NOT NULL DEFAULT 'Open'
      );
      CREATE TABLE intents (
        idempotency_key TEXT PRIMARY KEY NOT NULL,
        workflow_id TEXT NOT NULL,
        workflow_revision INTEGER NOT NULL,
        cmd_index INTEGER NOT NULL,
        queue TEXT NOT NULL DEFAULT 'default',
        priority INTEGER NOT NULL DEFAULT 0,
        activity_name TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL,
        attempt INTEGER NOT NULL,
        retry_attempt INTEGER NOT NULL,
        lease_owner TEXT NOT NULL DEFAULT '',
        lease_expires_at_ns INTEGER NOT NULL,
        next_attempt_at_ns INTEGER NOT NULL,
        progress_json TEXT NOT NULL DEFAULT '',
        output_json TEXT NOT NULL DEFAULT '',
        error_detail TEXT NOT NULL DEFAULT '',
        created_at_ns INTEGER NOT NULL,
        updated_at_ns INTEGER NOT NULL,
        retry_profile_json TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE timers (
        timer_id TEXT PRIMARY KEY NOT NULL,
        workflow_id TEXT NOT NULL,
        event_name TEXT NOT NULL,
        payload_json TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL,
        cron_expr TEXT NOT NULL DEFAULT '',
        cron_missed_policy TEXT NOT NULL DEFAULT '',
        fire_at_ns INTEGER NOT NULL,
        status TEXT NOT NULL,
        created_at_ns INTEGER NOT NULL,
        updated_at_ns INTEGER NOT NULL
      );
      CREATE TABLE signals (
        signal_id TEXT PRIMARY KEY NOT NULL,
        workflow_id TEXT NOT NULL,
        signal_name TEXT NOT NULL,
        payload_json TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL,
        lease_owner TEXT NOT NULL DEFAULT '',
        lease_expires_at_ns INTEGER NOT NULL,
        created_at_ns INTEGER NOT NULL,
        processed_at_ns INTEGER NOT NULL,
        claim_generation INTEGER NOT NULL DEFAULT ${negBias},
        claimed_at_ns INTEGER NOT NULL DEFAULT ${negBias},
        processed_by TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE barriers (
        barrier_id TEXT PRIMARY KEY NOT NULL,
        parent_workflow_id TEXT NOT NULL,
        completion_event TEXT NOT NULL,
        total INTEGER NOT NULL,
        succeeded INTEGER NOT NULL,
        failed INTEGER NOT NULL,
        dead_lettered INTEGER NOT NULL,
        revision INTEGER NOT NULL,
        completed INTEGER NOT NULL DEFAULT 0,
        created_at_ns INTEGER NOT NULL,
        updated_at_ns INTEGER NOT NULL,
        required_children_json TEXT NOT NULL DEFAULT '[]'
      );
      CREATE TABLE barrier_children (
        barrier_id TEXT NOT NULL,
        child_workflow_id TEXT NOT NULL,
        outcome TEXT NOT NULL,
        updated_at_ns INTEGER NOT NULL,
        PRIMARY KEY (barrier_id, child_workflow_id)
      );
      CREATE TABLE queues (
        queue TEXT PRIMARY KEY NOT NULL,
        paused INTEGER NOT NULL DEFAULT 0,
        updated_at_ns INTEGER NOT NULL
      );
      CREATE TABLE audit_log (
        workflow_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        revision INTEGER NOT NULL,
        at_ns INTEGER NOT NULL,
        kind TEXT NOT NULL,
        event_name TEXT NOT NULL DEFAULT '',
        detail TEXT NOT NULL DEFAULT '',
        idempotency_key TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (workflow_id, seq)
      );

      INSERT INTO workflows
        (workflow_id, workflow_type, dedupe_key, status_tag, schema_version, revision,
         state_json, created_at_ns, updated_at_ns, definition_version, closure)
      VALUES
        ('order:held', 'order.fulfillment', 'order:held', 'Completed', 1, ${(-BIAS + 4n).toString()},
         '{"order_id":"held","payment_id":"pay-held"}', ${(-BIAS + 100n).toString()},
         ${(-BIAS + 200n).toString()}, 1, 'Completed');

      INSERT INTO intents
        (idempotency_key, workflow_id, workflow_revision, cmd_index, queue, priority,
         activity_name, payload_json, status, attempt, retry_attempt, lease_owner,
         lease_expires_at_ns, next_attempt_at_ns, output_json, created_at_ns, updated_at_ns)
      VALUES
        ('10:order:held/1/0/14:charge_payment', 'order:held', ${(-BIAS + 1n).toString()},
         ${negBias}, 'payments', 0, 'charge_payment', '{"order_id":"held"}', 'Succeeded',
         ${(-BIAS + 1n).toString()}, ${negBias}, '', ${negBias}, ${negBias},
         '{"payment_id":"pay-held"}', ${(-BIAS + 100n).toString()}, ${(-BIAS + 200n).toString()});
    `);
  } finally {
    db.close();
  }
}

export function legacyCopy(backup: string, target: string, original: unknown): string {
  // Fail before launching a legacy process. Only the pristine offline image
  // is eligible, even if another database has the right schema marker.
  if (existsSync(target) || !deepEqual(dbSnapshot(backup), original)) {
    throw new Error("not the pre-activation image");
  }
  copyDb(backup, target, false);
  const meta = sqlExec(target, "SELECT key,value FROM schema_meta");
  if (!deepEqual(meta, [["schema_version", "1"]]) || !deepEqual(dbSnapshot(target), original)) {
    throw new Error("incompatible restore");
  }
  return target;
}

class StreamWatcher {
  readonly proc: ReturnType<typeof Bun.spawn>;
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly decoder = new TextDecoder();
  private data = "";

  constructor(cmd: string[], env: Record<string, string>) {
    this.proc = Bun.spawn(cmd, { env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    this.reader = (this.proc.stdout as ReadableStream<Uint8Array>).getReader();
  }

  async waitForPattern(pattern: RegExp, timeoutMs = 15_000): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const hit = pattern.exec(this.data);
      if (hit) {
        this.data = this.data.slice(hit.index + hit[0].length);
        return hit[1];
      }
      const res = await Promise.race([
        this.reader.read(),
        new Promise<"timeout">((r) => setTimeout(() => r("timeout"), 250)),
      ]);
      if (res === "timeout") continue;
      if (res.done) break;
      this.data += this.decoder.decode(res.value, { stream: true });
    }
    throw new Error(`pattern ${pattern} not matched in ${JSON.stringify(this.data)} (code=${this.proc.exitCode})`);
  }

  async readRemainder(): Promise<string> {
    let out = this.data;
    this.data = "";
    while (true) {
      const res = await this.reader.read();
      if (res.done) break;
      out += this.decoder.decode(res.value, { stream: true });
    }
    return out;
  }

  closeStdin(): void {
    (this.proc.stdin as { end(): void }).end();
  }

  terminate(): void {
    this.proc.kill("SIGTERM");
  }

  kill(): void {
    try {
      this.proc.kill("SIGKILL");
    } catch {
      // ignore
    }
  }

  async waitExit(): Promise<{ code: number | null; signal: string | null }> {
    await this.proc.exited;
    return { code: this.proc.exitCode, signal: this.proc.signalCode };
  }
}

async function withDrainingWorker<T>(
  binary: string,
  db: string,
  fn: (worker: StreamWatcher, port: number) => Promise<T>,
): Promise<T> {
  const watcher = new StreamWatcher([binary, "--port", "0", "--sqlite", db], cleanDemoEnv());
  try {
    const port = Number.parseInt(await watcher.waitForPattern(/127\.0\.0\.1:(\d+)\s/), 10);
    return await fn(watcher, port);
  } finally {
    if (watcher.proc.exitCode === null) {
      watcher.kill();
      await watcher.waitExit();
    }
  }
}

describe("MixedRelease (FL-38)", () => {
  let root: string;
  let db: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "fl38-"));
    db = join(root, "current.db");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function refuse(summary: Summary | null): void {
    expect(() => checkRetirement(summary, db, {}, HANDLER, {})).toThrow(/keep handler/);
  }

  test("test_inventory (offline + detached SQLite mutations)", async () => {
    if (BUILDS) {
      await withDemo(join(BUILDS, "new-demo"), db, {}, async (port) => {
        await submitOrder(port, "held", false);
        await waitFor(port, HELD, completed);
      });
    } else {
      seedOfflineV2CompletedOrder(db);
    }

    expect(inventory(db, {}, HANDLER, {})).toEqual(CLEAR);
    checkRetirement(CLEAR, db, {}, HANDLER, {});
    refuse(null);
    refuse({ ...CLEAR, phase: "draining" });
    refuse({ ...CLEAR, handler: [HANDLER[0], 2] });
    expect(() => inventory(db, {}, ["", 1], {})).toThrow(/expected a bound definition/);
    expect(() => inventory(db, {}, ["order.fulfillment", 0], {})).toThrow(
      /expected a bound definition/,
    );

    const completedCopy = copyDb(db, join(root, "completed.db"));
    sqlExec(db, "UPDATE workflows SET closure='Open'"); // still tagged Completed
    refuse(CLEAR);

    const manifest = { sleeping: backupDigest(db) };
    const supported = { sleeping: db };
    const summary = inventory(completedCopy, supported, HANDLER, manifest);
    expect(summary.retained.map((r) => [r[0], r[1]])).toEqual([["sleeping", "order:held"]]);
    expect(() => checkRetirement(summary, completedCopy, supported, HANDLER, manifest)).toThrow(
      /keep handler/,
    );
    expect(() => checkRetirement(CLEAR, completedCopy, {}, HANDLER, manifest)).toThrow(
      /restore set/,
    );
    expect(() =>
      checkRetirement(CLEAR, completedCopy, { sleeping: completedCopy }, HANDLER, {
        sleeping: backupDigest(completedCopy),
      }),
    ).toThrow(/expected a distinct backup/);

    const substitute = copyDb(completedCopy, join(root, "substitute.db"));
    expect(() =>
      checkRetirement(CLEAR, completedCopy, { sleeping: substitute }, HANDLER, manifest),
    ).toThrow(/restore image changed/);
    expect(() =>
      checkRetirement(CLEAR, completedCopy, { sleeping: join(root, "missing.db") }, HANDLER, manifest),
    ).toThrow(/ENOENT|no such file/i);

    // A compatible backup with no open work is a valid positive control.
    checkRetirement(CLEAR, completedCopy, { closed: substitute }, HANDLER, {
      closed: backupDigest(substitute),
    });

    const negBias = -BIAS;
    sqlExec(
      db,
      `INSERT INTO timers(timer_id,workflow_id,event_name,kind,
         fire_at_ns,status,created_at_ns,updated_at_ns)
       VALUES('sleep','order:held','wake','Once',${(negBias + 99n).toString()},'Scheduled',0,0)`,
    );
    sqlExec(
      db,
      `INSERT INTO signals(signal_id,workflow_id,signal_name,status,
         lease_owner,lease_expires_at_ns,created_at_ns,processed_at_ns,claim_generation)
       VALUES('wake','order:held','wake','InFlight','old',${(negBias + 1n).toString()},0,0,${(negBias + 2n).toString()})`,
    );
    const observed = inventory(db, {}, HANDLER, {});
    expect(observed.claims).toEqual([["signal", "order:held", "wake", "old", 2]]);
    expect(observed.retained[0][4]).toContainEqual(["timer", "sleep", "Scheduled", 99]);

    sqlExec(db, "UPDATE signals SET lease_owner='replacement' WHERE signal_id='wake'");
    expect(discrepancies(observed, inventory(db, {}, HANDLER, {}))).toEqual(["claims"]);
    refuse(observed);

    sqlExec(db, "UPDATE signals SET claim_generation=claim_generation+1 WHERE signal_id='wake'");
    expect(inventory(db, {}, HANDLER, {}).claims[0][4]).toBe(3);

    sqlExec(db, "UPDATE signals SET status='Parked', lease_owner='' WHERE signal_id='wake'");
    const parked = inventory(db, {}, HANDLER, {});
    expect(parked.claims).toEqual([]);
    expect(parked.retained[0][4]).toContainEqual(["signal", "wake", "Parked", 3]);
    refuse(parked);

    // Barrier review check
    sqlExec(
      db,
      `INSERT INTO barriers(barrier_id,parent_workflow_id,completion_event,total,succeeded,failed,
         dead_lettered,revision,completed,created_at_ns,updated_at_ns)
       VALUES('join','order:held','joined',${(negBias + 2n).toString()},${(negBias + 1n).toString()},
         ${negBias.toString()},${(negBias + 1n).toString()},${(negBias + 1n).toString()},1,0,0)`,
    );
    const withBarrier = inventory(db, {}, HANDLER, {});
    expect(withBarrier.retained[0][4]).toContainEqual(["barrier", "join", "Review", 1]);

    // Inconsistent lease check
    sqlExec(db, "UPDATE signals SET status='Pending', lease_owner='ghost' WHERE signal_id='wake'");
    expect(() => inventory(db, {}, HANDLER, {})).toThrow(/inconsistent lease/);
    sqlExec(db, "UPDATE signals SET status='Parked', lease_owner='' WHERE signal_id='wake'");

    sqlExec(db, "UPDATE workflows SET definition_version=0");
    expect(() => checkRetirement(CLEAR, db, {}, HANDLER, {})).toThrow(/ambiguous/);

    sqlExec(db, "UPDATE schema_meta SET value='3' WHERE key='active_protocol'");
    expect(() => checkRetirement(CLEAR, db, {}, HANDLER, {})).toThrow(/unsupported/);
  });

  test("legacyCopy rejects mutated or non-v1 images offline", () => {
    const v1 = join(root, "v1.db");
    const conn = new Database(v1);
    try {
      conn.run("CREATE TABLE schema_meta(key TEXT PRIMARY KEY, value TEXT)");
      conn.run("INSERT INTO schema_meta VALUES ('schema_version', '1')");
    } finally {
      conn.close();
    }
    const orig = dbSnapshot(v1);
    const restored = legacyCopy(v1, join(root, "restored-v1.db"), orig);
    expect(dbSnapshot(restored)).toEqual(orig);
    // Reject overwrite of existing target
    expect(() => legacyCopy(v1, restored, orig)).toThrow(/pre-activation/);
    // Reject modified source
    sqlExec(v1, "UPDATE schema_meta SET value='2'");
    expect(() => legacyCopy(v1, join(root, "unsafe.db"), orig)).toThrow(/pre-activation/);
    // Reject non-v1 even when matching snapshot
    const v2Snap = dbSnapshot(v1);
    expect(() => legacyCopy(v1, join(root, "wrong-schema.db"), v2Snap)).toThrow(
      /incompatible restore/,
    );
  });

  test.skipIf(!BUILDS)("test_legacy_boundary", async () => {
    const builds = BUILDS!;
    let normal!: Record<string, any>;
    let parked!: Record<string, any>;
    await withDemo(join(builds, "old-demo"), db, { seed: true }, async (port) => {
      normal = await waitFor(port, COMPLETE, completed);
      parked = await waitFor(
        port,
        PARKED,
        (d) => JSON.parse(d.envelope.state_json).unknown_charge_key,
      );
    });
    const original = dbSnapshot(db);
    const backup = copyDb(db, join(root, "pre.db"));
    const candidate = join(builds, "new-demo");
    refuseOpen(candidate, db, "blocked journal");
    let mapped!: Record<string, any>;
    await withDemo(candidate, db, { upgrade: true }, async (port) => {
      verifyBinding(normal, await httpRequest(port, COMPLETE));
      mapped = verifyBinding(parked, await httpRequest(port, PARKED));
      await submitOrder(port, "peer", false);
      await waitFor(port, PEER, completed);
    });
    const active = dbSnapshot(db);
    expect(() => legacyCopy(db, join(root, "unsafe.db"), original)).toThrow(/pre-activation/);
    expect(dbSnapshot(db)).toEqual(active);
    const restored = legacyCopy(backup, join(root, "restored.db"), original);
    for (let i = 0; i < 2; i++) {
      await withDemo(join(builds, "old-demo"), restored, {}, async (port) => {
        expect(await httpRequest(port, COMPLETE)).toEqual(normal);
        expect(await httpRequest(port, PARKED)).toEqual(parked);
      });
      await withDemo(candidate, db, {}, async (port) => {
        expect(await httpRequest(port, PARKED)).toEqual(mapped);
        expect(completed(await httpRequest(port, PEER))).toBe(true);
      });
    }
    expect(dbSnapshot(backup)).toEqual(original);
  });

  test.skipIf(!BUILDS)("test_definition_rollback", async () => {
    const builds = BUILDS!;
    const v2: HandlerId = [HANDLER[0], 2];
    let waiting!: Record<string, any>;
    await withDemo(join(builds, "v2-demo"), db, {}, async (port) => {
      await httpRequest(port, "/queues/inventory/pause", {});
      await submitOrder(port, "peer", false);
      waiting = await httpRequest(port, PEER);
      expect(waiting.envelope.definition_version).toBe(2);
      expect(waiting.intents[0].attempt).toBe(0);
    });
    const rollback = copyDb(db, join(root, "rollback.db"));
    await withDemo(join(builds, "v1-demo"), rollback, {}, async (port) => {
      await httpRequest(port, "/queues/inventory/resume", {});
      await submitOrder(port, "queued", false);
      await waitFor(port, QUEUED, completed);
      expect(await httpRequest(port, PEER)).toEqual(waiting);
    });
    const actual = inventory(rollback, {}, v2, {});
    expect(actual.retained.map((r) => r[1])).toEqual(["order:peer"]);
    expect(() => checkRetirement(actual, rollback, {}, v2, {})).toThrow(/keep handler/);
    let result!: Record<string, any>;
    await withDemo(join(builds, "v2-demo"), rollback, {}, async (port) => {
      result = await waitFor(port, PEER, completed);
      expect(result.intents.map((i: Record<string, any>) => i.attempt)).toEqual([1, 1, 1]);
    });
    await withDemo(join(builds, "v2-demo"), rollback, {}, async (port) => {
      expect(await httpRequest(port, PEER)).toEqual(result);
    });
    expect(inventory(db, {}, v2, {})).toEqual(actual);
  });

  async function finish(
    kill: boolean,
    key: string,
    payload: string,
    ledgerPath: string,
  ): Promise<void> {
    const builds = BUILDS!;
    const current = join(builds, "new-demo");
    const [recordedKey, recordedPayload, receipt] = JSON.parse(readFileSync(ledgerPath, "utf8"));
    expect([recordedKey, recordedPayload]).toEqual([key, payload]);
    let parked!: Record<string, any>;
    let settled!: Record<string, any>;
    await withDemo(current, db, {}, async (port) => {
      await waitFor(port, QUEUED, completed);
      if (kill) {
        parked = await waitFor(
          port,
          HELD,
          (d) => JSON.parse(d.envelope.state_json).unknown_charge_key === key,
        );
        const items = (await httpRequest(port, "/intents/unknown-outcomes")).items;
        expect(items.length).toBe(1);
        const [charge] = items;
        expect([charge.idempotency_key, charge.payload_json, charge.attempt]).toEqual([
          key,
          payload,
          1,
        ]);
        expect(
          parked.audit_log.filter((a: Record<string, any>) => a.kind === "LeaseRecovered").length,
        ).toBe(1);
      } else {
        settled = await waitFor(port, HELD, completed);
      }
    });
    if (kill) {
      const backup = copyDb(db, join(root, "parked.db"));
      const manifest = { "before-review": backupDigest(backup) };
      for (let i = 0; i < 2; i++) {
        await withDemo(current, db, {}, async (port) => {
          expect(await httpRequest(port, HELD)).toEqual(parked);
        });
      }
      await withDemo(current, db, {}, async (port) => {
        const review = {
          idempotency_key: key,
          expected_attempt: 1,
          evidence: { actor: "fixture", reference: "receipt-38", late_effect_excluded: false },
          outcome: { ConfirmedSucceeded: { output_json: JSON.stringify(receipt) } },
        };
        await httpRequest(port, RESOLVE, { ...review, expected_attempt: 2 }, 409);
        expect(await httpRequest(port, HELD)).toEqual(parked);
        await httpRequest(port, RESOLVE, review);
        settled = await waitFor(port, HELD, completed);
        expect(
          settled.audit_log.filter((a: Record<string, any>) => a.kind === "ActivityReconciled")
            .length,
        ).toBe(1);
      });
      const backups = { "before-review": backup };
      const actual = inventory(db, backups, HANDLER, manifest);
      expect(actual.retained.map((r) => [r[0], r[1]])).toEqual([["before-review", "order:held"]]);
      for (const report of [CLEAR, actual]) {
        expect(() => checkRetirement(report, db, backups, HANDLER, manifest)).toThrow(
          /keep handler/,
        );
      }
      expect(() => checkRetirement(CLEAR, db, {}, HANDLER, manifest)).toThrow(/restore set/);
      const restored = copyDb(backup, join(root, "review-copy.db"));
      for (const binName of ["v2-demo", "new-demo"] as const) {
        await withDemo(join(builds, binName), restored, {}, async (port) => {
          expect(await httpRequest(port, HELD)).toEqual(parked);
        });
      }
    }
    expect(JSON.parse(settled.envelope.state_json).payment_id).toBe(receipt.payment_id);
    const paidList = settled.intents.filter(
      (i: Record<string, any>) => i.activity_name === "charge_payment",
    );
    expect(paidList.length).toBe(1);
    const [paid] = paidList;
    expect([paid.idempotency_key, paid.payload_json, JSON.parse(paid.output_json)]).toEqual([
      key,
      payload,
      receipt,
    ]);
    const sortedIntents = settled.intents
      .map((i: Record<string, any>) => [i.activity_name, i.attempt, i.status])
      .sort();
    expect(sortedIntents).toEqual([
      ["charge_payment", 1, "Succeeded"],
      ["reserve_inventory", 1, "Succeeded"],
      ["ship_order", 1, "Succeeded"],
    ]);
    for (let i = 0; i < 2; i++) {
      await withDemo(current, db, {}, async (port) => {
        expect(await httpRequest(port, HELD)).toEqual(settled);
      });
    }
    expect(inventory(db, {}, HANDLER, {})).toEqual(CLEAR);
    if (!kill) {
      refuse({ ...CLEAR, phase: "draining" });
      checkRetirement(CLEAR, db, {}, HANDLER, {});
    }
  }

  async function overlap(kill: boolean): Promise<void> {
    const builds = BUILDS!;
    let key!: string;
    let payload!: string;
    let ledgerPath!: string;
    let secondPort!: number;
    let summary!: Summary;

    await withDrainingWorker(join(builds, "v1-demo"), db, async (old, first) => {
      await submitOrder(first, "held", true);
      [key, payload] = JSON.parse(await old.waitForPattern(/CHARGE (.+)\n/));
      expect(JSON.parse(payload).order_id).toBe("held");
      // Commit the synthetic payment independently before withholding its reply.
      ledgerPath = join(root, "receipt.json");
      const fd = openSync(ledgerPath, "wx");
      try {
        writeSync(fd, JSON.stringify([key, payload, { payment_id: "receipt-38" }]));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      await httpRequest(first, "/queues/inventory/pause", {});
      await submitOrder(first, "queued", false);
      await withDemo(join(builds, "v2-demo"), db, {}, async (second) => {
        secondPort = second;
        const before = await httpRequest(second, QUEUED);
        expect(before.intents[0].attempt).toBe(0);
        old.terminate();
        await old.waitForPattern(/(DRAINING)\n/);
        await httpRequest(second, "/queues/inventory/resume", {});
        await submitOrder(second, "peer", false);
        const peer = await waitFor(second, PEER, completed);
        expect(peer.envelope.definition_version).toBe(2);
        expect(await httpRequest(second, QUEUED)).toEqual(before);
        const lease = (await httpRequest(second, HELD)).intents.find(
          (i: Record<string, any>) => i.activity_name === "charge_payment",
        );
        expect([lease.status, lease.attempt, lease.idempotency_key, lease.payload_json]).toEqual([
          "InFlight",
          1,
          key,
          payload,
        ]);
        summary = inventory(db, {}, HANDLER, {});
        expect(summary.phase).toBe("draining");
        expect(summary.claims.length).toBe(1);
        const [kind, wid, command, owner, attempt] = summary.claims[0];
        expect([kind, wid, command, attempt]).toEqual(["intent", "order:held", key, 1]);
        expect(owner.startsWith(`fixture-v1-${first}:`)).toBe(true);
        expect(owner).toBe(lease.lease_owner);
        expect(new Set(summary.retained.map((r) => r[1]))).toEqual(
          new Set(["order:held", "order:queued"]),
        );
        refuse(CLEAR);
        refuse(summary);
        const started = performance.now();
        let recoveredNs: number | bigint | null = null;
        if (kill) {
          old.kill();
          const exit = await old.waitExit();
          expect(exit.signal).toBe("SIGKILL");
          const recovered = await waitFor(second, HELD, (d) =>
            d.intents.some((i: Record<string, any>) => i.status === "UnknownOutcome"),
          );
          const recs = recovered.audit_log.filter(
            (a: Record<string, any>) => a.kind === "LeaseRecovered",
          );
          expect(recs.length).toBe(1);
          expect(BigInt(recs[0].at_ns) >= BigInt(lease.lease_expires_at_ns)).toBe(true);
          recoveredNs = recs[0].at_ns;
        } else {
          old.closeStdin();
          const exit = await old.waitExit();
          expect(exit.code).toBe(0);
          expect(await old.readRemainder()).toContain(
            "drained cleanly (claimed=2, succeeded=2, unknown=0",
          );
        }
        expect(await httpRequest(second, QUEUED)).toEqual(before);
        expect(await httpRequest(second, PEER)).toEqual(peer);
        console.log(
          JSON.stringify({
            cut: kill ? "kill" : "EOF",
            owner,
            peer: second,
            key,
            expiry_floor_ns: lease.lease_expires_at_ns,
            recovered_ns: recoveredNs,
            elapsed_ms: Math.round(performance.now() - started),
          }),
        );
      });
    });

    const pending = sqlExec(
      db,
      "SELECT signal_id FROM signals WHERE workflow_id='order:held' AND status='Pending'",
    );
    expect(pending.length).toBe(1);
    const owners = sqlExec(
      db,
      "SELECT DISTINCT processed_by FROM signals WHERE workflow_id='order:peer' AND status='Processed'",
    );
    expect(owners).toEqual([[`fixture-v2-${secondPort}:signal_pump`]]);
    const after = inventory(db, {}, HANDLER, {});
    expect(discrepancies(summary, after)).toEqual(["phase", "claims", "retained"]);
    expect(after.claims).toEqual([]);
    refuse(summary);
    refuse(after);
    await finish(kill, key, payload, ledgerPath);
  }

  test.skipIf(!BUILDS)("test_graceful", async () => {
    await overlap(false);
  }, 60_000);

  test.skipIf(!BUILDS)("test_kill", async () => {
    await overlap(true);
  }, 60_000);
});
