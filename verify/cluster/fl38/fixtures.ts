/** Offline SQLite seeding, legacy restore checks, and draining worker fixtures for FL-38. */
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  cleanDemoEnv,
  copyDb,
  dbSnapshot,
  deepEqual,
  sqlExec,
} from "../cluster-harness.ts";
import { BIAS, type HandlerId, type Summary } from "../fl38-inventory.ts";

export const HANDLER: HandlerId = ["order.fulfillment", 1];
export const CLEAR: Summary = { handler: HANDLER, phase: "drained", claims: [], retained: [] };
export const HELD = "/workflows/order%3Aheld";
export const QUEUED = "/workflows/order%3Aqueued";
export const PEER = "/workflows/order%3Apeer";

export const BUILDS = process.env.FL38_BUILDS ? resolve(process.env.FL38_BUILDS) : null;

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
export function seedOfflineV2CompletedOrder(dbPath: string): void {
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

export class StreamWatcher {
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

export async function withDrainingWorker<T>(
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
