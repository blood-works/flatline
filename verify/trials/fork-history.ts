/** Fork the same v1 backup before dispatch. Continue one branch on each writer. */
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  commitStep,
  require,
  restoreJournal,
  snapshotJournal,
  Trial,
  unpack,
  withPostgres,
} from "../operations/_trial.ts";
import { CHARGE, Expected, Gateway, TICK } from "./_fault-harness.ts";
import { canonical, mismatch, parseJsonStrict, toBigInt } from "./trial-history.ts";

export const STEPS = [
  "timers",
  "catchup",
  "take-charge",
  "paid",
  "partial",
  "duplicate",
  "conflict",
  "take-ship",
  "dead",
  "complete",
] as const;

export function tickNs(step: string): number | null {
  if (step === "timers" || step === "catchup") return 3 * TICK;
  if (
    step === "partial" ||
    step === "duplicate" ||
    step === "conflict" ||
    step === "complete" ||
    step === "converge"
  ) {
    return 5;
  }
  if (step === "schedule" || step === "migrate" || step === "upgrade") {
    return null; // No logical clock is supplied to these operations.
  }
  if (step === "resend") return 0;
  if (
    [
      "create",
      "send",
      "claim",
      "advance",
      "take-charge",
      "take-ship",
      "paid",
      "dead",
      "sent",
      "stale",
      "ack",
      "replay",
    ].includes(step)
  ) {
    return 1;
  }
  throw new Error(`no fixture clock for ${step}`);
}

export function project(
  rows: Record<string, Array<Record<string, any>>>,
  upgraded: boolean,
  clocks: Record<string, any>,
  pg: boolean,
): Record<string, any> {
  /** Check the explicit v2 migration delta before comparing all common fields. */
  const workflows = unpack(rows.workflows!);
  require(workflows.length === 1, workflows);
  const wf = { ...workflows[0]! };
  const audit = unpack(rows.audit_log!)
    .map((r) => ({ ...r }))
    .sort((a, b) => (toBigInt(a.seq) < toBigInt(b.seq) ? -1 : toBigInt(a.seq) > toBigInt(b.seq) ? 1 : 0));

  if (upgraded) {
    const defVer = wf.definition_version;
    const closure = wf.closure;
    const reqId = wf.request_identity;
    delete wf.definition_version;
    delete wf.closure;
    delete wf.request_identity;
    require(
      toBigInt(defVer) === 1n && closure === "Open" && reqId === "",
      "invalid historical binding",
    );
    const note = audit.splice(2, 1)[0]!;
    const detail = parseJsonStrict(note.detail) as Record<string, any>;
    require(
      note.kind === "DefinitionMigrated" &&
        toBigInt(note.revision) === toBigInt(wf.revision) &&
        toBigInt(wf.revision) === 2n &&
        detail.operator === "fixture" &&
        detail.evidence_ref === "fault-v1" &&
        detail.target_definition === 1,
      "migration authority",
    );
    require(
      toBigInt(wf.updated_at_ns) === toBigInt(note.at_ns) && toBigInt(note.at_ns) > 0n,
      "migration clock",
    );
    if (!Object.prototype.hasOwnProperty.call(clocks, "migration")) {
      clocks.migration = note.at_ns;
    }
    require(toBigInt(clocks.migration) === toBigInt(note.at_ns), "changed migration");
    wf.revision = 1;
    wf.updated_at_ns = 0;
    for (const row of audit.slice(2)) {
      row.seq = Number(toBigInt(row.seq) - 1n);
      if (row.kind === "TimerFired" || row.kind === "BarrierCompleted") {
        require(toBigInt(row.revision) === 2n, "wrong parent revision");
        row.revision = 1;
      }
    }
  }

  const intents = unpack(rows.intents!)
    .map((x) => ({ ...x }))
    .sort((a, b) =>
      toBigInt(a.cmd_index) < toBigInt(b.cmd_index)
        ? -1
        : toBigInt(a.cmd_index) > toBigInt(b.cmd_index)
          ? 1
          : 0,
    );
  for (const item of intents) {
    if (upgraded) {
      const rp = item.retry_profile_json;
      delete item.retry_profile_json;
      require(rp === "", "unexpected retry profile");
    }
    const key: string = item.idempotency_key;
    if (item.status === "InFlight") {
      const expiry = item.lease_expires_at_ns;
      const start = item.updated_at_ns;
      delete item.lease_expires_at_ns;
      delete item.updated_at_ns;
      const startBig = toBigInt(start);
      const expiryBig = toBigInt(expiry);
      require(upgraded ? startBig > 1n : startBig === 1n, "wrong clock source");
      require(expiryBig - startBig === 3_600_000_000_000n, "wrong lease duration");
      clocks[key] = [start, expiry];
    }
    if (item.status === "Succeeded" || item.status === "DeadLetter") {
      const at = item.updated_at_ns;
      const atBig = toBigInt(at);
      const [begin, end] = clocks[key] as [number | bigint, number | bigint];
      require(toBigInt(begin) <= atBig && atBig < toBigInt(end), "settlement outside lease");
      const settleKey = `${key}/settle`;
      if (!Object.prototype.hasOwnProperty.call(clocks, settleKey)) {
        clocks[settleKey] = at;
      }
      require(toBigInt(clocks[settleKey]) === atBig, "settlement changed");
      item.updated_at_ns = 1;
    }
  }

  const signals: Record<string, Record<string, any>> = {};
  for (const rawMsg of unpack(rows.signals!)) {
    const msg = { ...rawMsg };
    if (upgraded) {
      const gen = msg.claim_generation;
      const claimedAt = msg.claimed_at_ns;
      const procBy = msg.processed_by;
      delete msg.claim_generation;
      delete msg.claimed_at_ns;
      delete msg.processed_by;
      require(
        toBigInt(gen) === 0n && toBigInt(claimedAt) === 0n && procBy === "",
        "unexpected delivery authority",
      );
    }
    if (String(msg.signal_id).startsWith("intent:")) {
      const data = parseJsonStrict(msg.payload_json) as Record<string, any>;
      const key: string = data.idempotency_key;
      const settleBig = toBigInt(clocks[`${key}/settle`]);
      require(
        toBigInt(data.updated_at_ns) === toBigInt(msg.created_at_ns) &&
          toBigInt(msg.created_at_ns) === settleBig,
        "wrong receipt time",
      );
      if (upgraded) {
        const rp = data.retry_profile;
        delete data.retry_profile;
        require(rp === null, "unexpected notification policy");
      }
      data.updated_at_ns = 1;
      msg.created_at_ns = 1;
      msg.payload_json = canonical(data);
    } else if (pg && upgraded && String(msg.signal_id).startsWith("timer:")) {
      require(toBigInt(msg.created_at_ns) > BigInt(3 * TICK), "wrong timer signal clock");
      msg.created_at_ns = 3 * TICK;
    } else if (msg.signal_name === "joined") {
      const data = parseJsonStrict(msg.payload_json) as Record<string, any>;
      if (upgraded) {
        const reqChildren = data.required_children;
        delete data.required_children;
        require(canonical(reqChildren) === "[]", "changed child bindings");
      }
      msg.payload_json = canonical(data);
    }
    signals[msg.signal_id] = msg;
  }

  const barriers = unpack(rows.barriers!);
  require(barriers.length === 1, barriers);
  const barrier = { ...barriers[0]! };
  // SQLite has no Boolean storage class. Do not coerce any other fields.
  const flag = barrier.completed;
  if (pg) {
    require(typeof flag === "boolean", "invalid PostgreSQL barrier flag");
  } else {
    require(
      (typeof flag === "number" || typeof flag === "bigint") &&
        (toBigInt(flag) === 0n || toBigInt(flag) === 1n),
      "invalid SQLite barrier flag",
    );
    barrier.completed = toBigInt(flag) === 1n;
  }
  if (upgraded) {
    const reqJson = barrier.required_children_json;
    delete barrier.required_children_json;
    require(canonical(parseJsonStrict(reqJson)) === "[]", "changed child membership");
  }

  const timers = unpack(rows.timers!).map((t) => ({ ...t }));
  if (pg && upgraded) {
    for (const timer of timers) {
      if (
        timer.status === "Fired" ||
        (timer.status === "Scheduled" && toBigInt(timer.fire_at_ns) > BigInt(TICK))
      ) {
        require(toBigInt(timer.updated_at_ns) > BigInt(3 * TICK), "wrong timer clock");
        timer.updated_at_ns = 3 * TICK;
      }
    }
    for (const row of audit) {
      if (row.kind === "TimerFired") {
        require(toBigInt(row.at_ns) > BigInt(3 * TICK), "wrong timer audit clock");
        row.at_ns = 3 * TICK;
      } else if (row.kind === "ActivityCompleted" || row.kind === "ActivityDeadLettered") {
        const settleBig = toBigInt(clocks[`${row.idempotency_key}/settle`]);
        require(toBigInt(row.at_ns) === settleBig, "wrong settlement audit clock");
        row.at_ns = 1;
      }
    }
  }

  const receipts: Record<string, string> = {};
  for (const i of intents) {
    if (i.status === "Succeeded") receipts[i.idempotency_key] = i.output_json;
  }
  return {
    state: wf,
    commands: intents,
    signals,
    audit,
    barrier,
    children: rows.barrier_children,
    timers,
    receipts,
  };
}

export async function advance(
  t: Trial,
  gateway: Gateway,
  step: string,
  expected: Expected,
  clocks: Record<string, any>,
  upgraded: boolean,
): Promise<Record<string, any>> {
  const tick = tickNs(step);
  if (step === "paid") {
    const matching = unpack(t.state().intents!).filter((x) => x.idempotency_key === CHARGE);
    require(matching.length === 1, matching);
    const item = matching[0]!;
    const amount: number = (parseJsonStrict(item.payload_json) as Record<string, any>).amount;
    require(
      item.status === "InFlight" && toBigInt(item.attempt) === 1n && amount === 12,
      "unexpected request",
    );
    const request = {
      ...item,
      payload_json: canonical({ scope: "shop", operation: "order-1", amount }),
    };
    require(gateway.reserve("branch", request) === "send", "duplicate request");
    require(gateway.capture(request, tick!) === 42, "wrong receipt");
  }
  const marker = await t.kill(step);
  require(
    step === "conflict" ? marker.startsWith("INVALID ") : marker === "COMMIT",
    [step, marker],
  );
  const rows = t.reopenTwice(step);
  expected.step(step);
  expected.verify(rows);
  const view = project(rows, upgraded, clocks, Boolean(t.url));
  view.input = step;
  view.tick_ns = tick;
  view.outcome = marker;
  view.provider = {
    reviews: gateway.inspect("reviews"),
    requests: gateway.inspect("requests"),
    captures: gateway.inspect("captures"),
    replies: gateway.inspect("replies"),
  };
  if (Object.prototype.hasOwnProperty.call(view.receipts, CHARGE)) {
    require(
      canonical(view.provider.requests) === canonical([["shop", "order-1", 1]]) &&
        canonical(view.provider.captures) === canonical([["shop", "order-1", 1, 12, 42]]) &&
        canonical(view.provider.replies) === canonical([[42]]) &&
        view.receipts[CHARGE] === "42",
      "provider mismatch",
    );
  } else {
    require(
      Object.values<unknown[]>(view.provider).every((arr) => arr.length === 0),
      "premature effect",
    );
  }
  return view;
}

export async function fork(
  candidate: string,
  legacy: string,
  port: number | null,
): Promise<Record<string, any>> {
  const workOld = mkdtempSync(join(tmpdir(), "flatline-fork-old-"));
  const workNew = mkdtempSync(join(tmpdir(), "flatline-fork-new-"));

  const runBranches = async (urlOld: string | null, urlNew: string | null) => {
    const oldTrial = new Trial(workOld, legacy, urlOld);
    const newTrial = new Trial(workNew, legacy, urlNew);
    const baseline = new Expected();
    let initial!: Record<string, Array<Record<string, any>>>;
    for (const step of ["create", "schedule", "send", "claim", "advance"] as const) {
      initial = await commitStep(oldTrial, step);
      baseline.step(step);
      baseline.verify(initial);
      if (step === "claim") {
        oldTrial.rememberApproval(initial, "approval");
      }
    }
    restoreJournal(snapshotJournal(oldTrial), newTrial);
    require(canonical(newTrial.state()) === canonical(initial), "backup differs");
    newTrial.importJournal(candidate, initial);
    const mapped = await commitStep(newTrial, "migrate");
    require(canonical(oldTrial.state()) === canonical(initial), "branch isolation");
    const migrated = baseline.clone();
    migrated.step("migrate");
    migrated.verify(mapped);

    const left = new Gateway(oldTrial.folder);
    const right = new Gateway(newTrial.folder);
    const clocks: [Record<string, any>, Record<string, any>] = [{}, {}];
    let before = project(initial, false, clocks[0], Boolean(port));
    require(
      canonical(before) === canonical(project(mapped, true, clocks[1], Boolean(port))),
      "migration changed work",
    );
    const digest = createHash("sha256");
    for (let index = 0; index < STEPS.length; index++) {
      const step = STEPS[index]!;
      const a = await advance(oldTrial, left, step, baseline, clocks[0], false);
      const b = await advance(newTrial, right, step, migrated, clocks[1], true);
      const first = mismatch(index, a, b, before.receipts);
      require(first === null, first);
      digest.update(`${canonical(a)}\n`, "utf8");
      before = a;
    }
    return {
      store: port ? "pg" : "sqlite",
      steps: [...STEPS],
      digest: digest.digest("hex"),
      clocks,
      provider: before.provider,
      receipts: before.receipts,
    };
  };

  try {
    if (port !== null) {
      return await withPostgres(port, (urlOld) =>
        withPostgres(port, (urlNew) => runBranches(urlOld, urlNew)),
      );
    }
    return await runBranches(null, null);
  } finally {
    rmSync(workOld, { recursive: true, force: true });
    rmSync(workNew, { recursive: true, force: true });
  }
}
