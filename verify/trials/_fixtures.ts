/** Shared constructed fixture helpers for offline trial reviewer & capture tests. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { CHILD, KIT, PHASES, WRITERS } from "./review-trials.ts";

export const OLD: Record<string, any> = {
  input: "approve",
  tick_ns: 1,
  state: "ready",
  revision: 1,
  commands: ["charge"],
  payloads: [{ amount: 1 }],
  attempts: { charge: 1 },
  timers: {},
  signals: {},
  children: {},
  receipts: { reserve: 42 },
  outcome: "accepted",
  audit: ["approved"],
  requests: [],
  effects: [],
  operator: null,
  schedule: ["worker"],
  entropy: [31],
};

export function streamText(
  role: string,
  decisions: Array<Record<string, any>>,
  changes: Record<string, any> = {},
): string {
  const head: Record<string, any> = {
    role,
    steps: decisions.length,
    application: "order",
    scenario: "interrupted",
    revision: `${role}-build`,
    store: "sqlite",
    flatline: "0.1.1",
    blood: "0.0.28",
    seed: 31,
    lock_sha256: "a".repeat(64),
    ...changes,
  };
  return [head, ...decisions].map((r) => `${JSON.stringify(r)}\n`).join("");
}

export function checkpoints(
  kind: string,
  op: string,
  value: number,
  receipt: number,
  child: number,
): Array<Record<string, any>> {
  const plan: Array<Record<string, any>> = [];
  for (let i = 0; i < PHASES.length; i++) {
    const phase = PHASES[i]!;
    const row: Record<string, any> = {
      phase,
      kind,
      operation: op,
      command: `${kind}-1`,
      attempt: 1,
      value,
      revision: 1,
      status: "UnknownOutcome",
      receipt: null,
      downstream: null,
    };
    if (phase === "stale" || phase === "insufficient" || phase === "review") {
      Object.assign(row, {
        actor: "operator",
        reference: `report-${phase}-${op}`,
        reviewed_attempt: phase === "stale" ? 0 : 1,
        decision: phase === "review" ? "ConfirmedSucceeded" : "Refused",
      });
    }
    if (i >= 6) {
      Object.assign(row, { status: "Succeeded", receipt });
    }
    if (i >= 7) {
      Object.assign(row, {
        revision: 2,
        downstream: { command: `${kind}-2`, attempt: 1, receipt: child },
      });
    }
    plan.push(row);
  }
  return plan;
}

export function saveJson(path: string, data: unknown): void {
  writeFileSync(path, JSON.stringify(data), "utf8");
}

export function changeJsonl(
  path: string,
  alter: (data: Array<Record<string, any>>) => void,
): void {
  const lines = readFileSync(path, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.length > 0);
  const data = lines.map((l) => JSON.parse(l) as Record<string, any>);
  alter(data);
  writeFileSync(path, data.map((r) => `${JSON.stringify(r)}\n`).join(""), "utf8");
}

export function capture(
  folder: string,
  kind: string,
  lost: boolean,
  operations: readonly string[],
  value: number,
): [Array<Record<string, any>>, Array<Record<string, any>>] {
  mkdirSync(folder);
  const db = join(folder, "synthetic");
  const providerScript = join(KIT, "provider.ts");

  const provider = (args: string[], expectedCode = 0): any => {
    const proc = Bun.spawnSync([process.execPath, providerScript, db, ...args], {
      stdout: "pipe",
      stderr: "pipe",
      timeout: 10_000,
    });
    const stderr = new TextDecoder().decode(proc.stderr ?? new Uint8Array());
    const stdout = new TextDecoder().decode(proc.stdout ?? new Uint8Array());
    if (proc.exitCode !== expectedCode) {
      throw new Error(stderr || `provider exited ${proc.exitCode}`);
    }
    return stdout ? JSON.parse(stdout) : null;
  };

  provider(["init"]);
  const plan = operations.map((op) => ({ kind, operation: op, value }));
  for (let i = 0; i < operations.length; i++) {
    const op = operations[i]!;
    provider(
      [
        "issue",
        kind,
        op,
        `${kind}-${2 * i + 1}`,
        "1",
        String(value),
        ...(lost ? ["--lose-reply"] : []),
      ],
      lost ? 75 : 0,
    );
  }
  const parked = provider(["ledger"]);
  if (lost) {
    saveJson(join(folder, "parked.json"), parked);
  }

  const groups: Array<Array<Record<string, any>>> = [];
  for (let i = 0; i < parked.effects.length; i++) {
    const effect = parked.effects[i]!;
    const op: string = effect.operation;
    const receipt: number = effect.receipt;
    const key = `${kind}-${2 * i + 2}`;
    const reply = provider(["issue", CHILD[kind]!, op, key, "1", String(receipt)]);
    const group = checkpoints(kind, op, value, receipt, reply.receipt);
    for (const row of group) {
      row.command = `${kind}-${2 * i + 1}`;
      if (row.downstream) {
        row.downstream.command = key;
      }
      if (Object.prototype.hasOwnProperty.call(row, "decision")) {
        row.submitted = {
          outcome: row.phase === "insufficient" ? "ConfirmedNotExecuted" : "ConfirmedSucceeded",
          late_effect_excluded: false,
          receipt: row.receipt,
        };
      }
    }
    groups.push(lost ? group : [group[7]!]);
  }

  const events: Array<Record<string, any>> = [];
  const phaseCount = groups[0]!.length;
  for (let p = 0; p < phaseCount; p++) {
    for (const g of groups) {
      events.push(g[p]!);
    }
  }

  const ledger = provider(["ledger"]);
  saveJson(join(folder, "final.json"), ledger);
  saveJson(join(folder, "journal.json"), events);

  const records: Array<Record<string, any>> = [];
  const known: Record<string, any> = {};
  for (let index = 0; index < events.length; index++) {
    const row = events[index]!;
    const first = row.phase === "park" || !lost;
    const end = row.phase === "finish";
    if (row.receipt !== null) {
      known[row.command] = row.receipt;
    }
    let child: any = null;
    if (end) {
      child = row.downstream;
      known[child.command] = child.receipt;
    }
    let operator: Record<string, any> | null = null;
    const audit: Array<Record<string, any>> = [];
    if (row.phase === "park") {
      audit.push({ kind: "LeaseRecovered", idempotency_key: row.command });
    }
    if (end) {
      if (!lost) {
        audit.push({ kind: "ActivityCompleted", idempotency_key: row.command });
      }
      audit.push({ kind: "ActivityCompleted", idempotency_key: child.command });
    }
    if (Object.prototype.hasOwnProperty.call(row, "decision")) {
      operator = {
        command: row.command,
        actor: row.actor,
        reference: row.reference,
        decision: row.decision,
        reviewed_attempt: row.reviewed_attempt,
      };
    }
    if (row.phase === "review") {
      audit.push({
        kind: "ActivityReconciled",
        idempotency_key: row.command,
        detail: {
          expected_attempt: 1,
          outcome: "confirmed_succeeded",
          reason: "",
          evidence: {
            actor: row.actor,
            reference: row.reference,
            late_effect_excluded: false,
          },
        },
      });
    }
    const entries = (table: "requests" | "effects") =>
      ledger[table].filter(
        (entry: any) =>
          entry.operation === row.operation && (entry.kind === kind ? first : end),
      );
    const requests = entries("requests");
    const observation =
      plan.length === 1 ? row.phase : { phase: row.phase, command: row.command };
    const attempts: Record<string, number> = {};
    for (const r of requests) attempts[r.command] = 1;
    records.push({
      ...OLD,
      input: observation,
      tick_ns: index,
      revision: row.revision,
      state: row.status,
      audit,
      requests,
      effects: entries("effects"),
      commands: requests.map((r: any) => r.command),
      payloads: requests.map((r: any) => r.value),
      attempts,
      operator,
      receipts: { ...known },
    });
  }
  return [plan, records];
}

export function createCase(
  root: string,
  kind: string,
  store = "sqlite",
  scenario = "lost-reply",
  operations?: readonly string[],
  value?: number,
): string {
  const folder = join(root, kind, store, scenario);
  mkdirSync(folder, { recursive: true });
  const ops = operations ?? [`${kind}-${store}-${scenario}`];
  const val = value ?? (kind === "fulfil" ? 1200 : 7);
  const histories: Record<string, Array<Record<string, any>>> = {};
  let plan: Array<Record<string, any>> = [];
  for (const writer of WRITERS) {
    const [p, hist] = capture(join(folder, writer), kind, scenario === "lost-reply", ops, val);
    plan = p;
    histories[writer] = hist;
  }
  saveJson(join(folder, "plan.json"), plan);
  // Constructed expectation for the checker test only.
  histories.expected = histories.historical!;
  for (const role of ["expected", ...WRITERS] as const) {
    writeFileSync(
      join(folder, `${role}.jsonl`),
      streamText(role, histories[role]!, {
        application: kind,
        scenario,
        store,
        flatline: role === "historical" ? "0.1.0" : "0.1.1",
      }),
      "utf8",
    );
  }
  return folder;
}
