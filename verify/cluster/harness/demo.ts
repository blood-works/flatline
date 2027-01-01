/** Demo HTTP server helpers and v0.1.0 -> v1 binding checks for P3 cluster verification. */
import { canonical, parseJsonStrict } from "../../verdicts/history-verdict.ts";
import { deepEqual } from "./metrics.ts";
import { dbSnapshot, isPgUrl } from "./store.ts";

export const ADMIN = "/admin/v1";
export const PARKED = "/workflows/order%3Ademo-crash-1";
export const COMPLETE = "/workflows/order%3Ademo-ok-1";
export const RESOLVE = "/intents/reconcile";

export function cleanDemoEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (
      v !== undefined &&
      k !== "DATABASE_URL" &&
      k !== "FLATLINE_PG_URL" &&
      k !== "FLATLINE_SQLITE_PATH"
    ) {
      env[k] = v;
    }
  }
  return { ...env, ...extra };
}

export async function httpRequest(
  port: number,
  path: string,
  body: unknown = null,
  expected = 200,
  prefix = ADMIN,
): Promise<any> {
  const url = `http://127.0.0.1:${port}${prefix}${path}`;
  const resp = await fetch(url, {
    method: body === null ? "GET" : "POST",
    headers: body === null ? undefined : { "Content-Type": "application/json" },
    body: body === null ? undefined : JSON.stringify(body),
  });
  const raw = await resp.text();
  if (resp.status !== expected) {
    throw new Error(`HTTP ${path} expected ${expected}, got ${resp.status}: ${raw}`);
  }
  return expected === 200 ? parseJsonStrict(raw) : null;
}

export async function submitOrder(port: number, orderId: string, crash: boolean): Promise<void> {
  await httpRequest(
    port,
    "/orders",
    {
      order_id: orderId,
      customer_id: "upgrade-test",
      amount_cents: 12900,
      simulate_crash_on_charge: crash,
    },
    201,
    "",
  );
}

export async function waitFor(
  port: number,
  path: string,
  predicate: (detail: any) => unknown,
  timeoutMs = 30_000,
): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const detail = await httpRequest(port, path);
    if (predicate(detail)) return detail;
    if (Date.now() >= deadline) {
      throw new Error(`waitFor timeout on ${path}: ${canonical(detail)}`);
    }
    await Bun.sleep(100);
  }
}

export function completed(detail: any): boolean {
  return detail.envelope.status_tag === "Completed";
}

export function verifyBinding(original: any, reopened: any): any {
  const oldEnv = original.envelope;
  if ("definition_version" in oldEnv) {
    if (!deepEqual(reopened, original)) {
      throw new Error("reopened workflow diverged from bound original");
    }
    return reopened;
  }
  const wf = oldEnv.workflow_id;
  const newEnv = reopened.envelope;
  const expectedEnv = {
    ...oldEnv,
    definition_version: 1,
    closure: "Open",
    revision: Number(oldEnv.revision) + 1,
    updated_at_ns: newEnv.updated_at_ns,
  };
  if (!deepEqual(newEnv, expectedEnv)) {
    throw new Error("unexpected migrated envelope");
  }
  const log = original.audit_log;
  const migration = reopened.audit_log[reopened.audit_log.length - 1];
  const intents = original.intents.map((command: any) => ({ ...command, retry_profile: null }));
  const expectedReopened = {
    ...original,
    envelope: newEnv,
    intents,
    audit_log: [...log, migration],
  };
  if (!deepEqual(reopened, expectedReopened)) {
    throw new Error("unexpected migrated workflow record");
  }
  const expectedMigration = {
    workflow_id: wf,
    seq: log.length + 1,
    revision: newEnv.revision,
    at_ns: newEnv.updated_at_ns,
    kind: "DefinitionMigrated",
    event_name: "definition_migration",
    idempotency_key: "",
    detail: migration.detail,
  };
  if (!deepEqual(migration, expectedMigration)) {
    throw new Error("unexpected DefinitionMigrated audit entry");
  }
  const expectedDetail = {
    workflow_id: wf,
    workflow_type: oldEnv.workflow_type,
    expected_revision: oldEnv.revision,
    expected_definition: 0,
    target_definition: 1,
    operator: "flatline-demo",
    quarantine: false,
    accepted_events: [
      "activity.succeeded",
      "activity.failed",
      "activity.dead_letter",
      "activity.unknown_outcome",
    ],
    accepted_activities: [
      "reserve_inventory",
      "charge_payment",
      "ship_order",
      "refund_payment",
      "release_inventory",
    ],
    evidence_ref: "cli-v0.1.0/order.fulfillment/v1",
  };
  if (!deepEqual(parseJsonStrict(migration.detail), expectedDetail)) {
    throw new Error("unexpected DefinitionMigrated detail");
  }
  return reopened;
}

export function refuseOpen(
  candidate: string,
  db: string,
  diagnostic: string,
  offline = false,
): void {
  const before = dbSnapshot(db);
  const command = [candidate, "--port", "0"];
  const env = cleanDemoEnv();
  if (offline) command.push("--upgrade-v1-offline");
  if (!isPgUrl(db)) {
    command.push("--sqlite", db);
  } else {
    env.FLATLINE_PG_URL = db;
  }
  const result = Bun.spawnSync(command, { env, stdout: "pipe", stderr: "pipe" });
  const stderr = result.stderr.toString("utf8");
  if (result.exitCode !== 1 || !stderr.includes(diagnostic)) {
    throw new Error(`expected refusal (${diagnostic}), got code=${result.exitCode}: ${stderr}`);
  }
  if (!deepEqual(before, dbSnapshot(db))) {
    throw new Error("refused open modified the journal");
  }
}

export async function withDemo<T>(
  binary: string,
  db: string,
  opts: { seed?: boolean; upgrade?: boolean },
  fn: (port: number) => Promise<T>,
): Promise<T> {
  const command = [binary, "--port", "0"];
  const env = cleanDemoEnv();
  if (!isPgUrl(db)) {
    command.push("--sqlite", db);
  } else {
    env.FLATLINE_PG_URL = db;
  }
  if (opts.upgrade) command.push("--upgrade-v1-offline");
  if (opts.seed) command.push("--seed-demo");
  const proc = Bun.spawn(command, {
    env,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  try {
    let banner = "";
    const deadline = Date.now() + 30_000;
    let port: number | null = null;
    while (Date.now() < deadline) {
      const remaining = deadline - Date.now();
      const res = await Promise.race([
        reader.read(),
        new Promise<"timeout">((r) => setTimeout(() => r("timeout"), Math.min(remaining, 1000))),
      ]);
      if (res === "timeout") continue;
      if (res.done) {
        throw new Error(`demo exited before listening: ${JSON.stringify(banner)}`);
      }
      banner += decoder.decode(res.value, { stream: true });
      const match = /127\.0\.0\.1:(\d+)\s/.exec(banner);
      if (match) {
        port = Number.parseInt(match[1], 10);
        break;
      }
    }
    if (port === null) {
      throw new Error("demo startup timeout");
    }
    return await fn(port);
  } finally {
    try {
      proc.kill("SIGKILL");
    } catch {
      // ignore
    }
    await proc.exited;
    try {
      await reader.cancel();
    } catch {
      // ignore
    }
  }
}
