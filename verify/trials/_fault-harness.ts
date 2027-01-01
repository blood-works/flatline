/** Shared fault-injection writer builder, Expected model, Gateway, and catalogue harness. */
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";

import {
  commitStep,
  findFixture,
  normalizeInt,
  require,
  ROOT,
  type Trial,
  unpack,
} from "../operations/_trial.ts";
import { canonical, parseJsonStrict, toBigInt } from "./trial-history.ts";

export const TICK = 60_000_000_000;
export const CHARGE = "5:batch/1/0/6:charge";
export const SHIP = "5:batch/1/1/4:ship";
export const OLD_COMMIT = "4c5a2927b2de9b14029e5c6b6f0c42b783ab9fe4";

export class Expected {
  revision = 0;
  state = "0";
  audit: string[] = [];
  signals: Record<string, [string, string]> = {};
  timers: Record<string, [string, number]> = {};
  children: Record<string, string> = {};
  barrier: [number, number, number, boolean] | null = null;
  intents: Record<string, [string, number, number]> = {};

  clone(): Expected {
    const copy = new Expected();
    copy.revision = this.revision;
    copy.state = this.state;
    copy.audit = [...this.audit];
    copy.signals = structuredClone(this.signals);
    copy.timers = structuredClone(this.timers);
    copy.children = structuredClone(this.children);
    copy.barrier = this.barrier ? [...this.barrier] : null;
    copy.intents = structuredClone(this.intents);
    return copy;
  }

  step(name: string): void {
    switch (name) {
      case "create":
        this.audit.push("Initialized");
        break;
      case "schedule":
        this.timers.cancel = ["Scheduled", TICK];
        break;
      case "send":
      case "resend": {
        const key = name === "send" ? "approval" : "recheck";
        this.signals[key] = ["approved", "Pending"];
        break;
      }
      case "claim": {
        const key = "recheck" in this.signals ? "recheck" : "approval";
        this.signals[key] = ["approved", "InFlight"];
        break;
      }
      case "ack":
        this.signals.recheck = ["approved", "Processed"];
        break;
      case "advance":
        this.revision = 1;
        this.state = "1";
        this.signals.approval = ["approved", "Processed"];
        this.intents = {
          [CHARGE]: ["Pending", 0, 0],
          [SHIP]: ["Pending", 0, 0],
        };
        this.timers = {
          cancel: ["Cancelled", TICK],
          once: ["Scheduled", TICK],
          cron: ["Scheduled", TICK],
        };
        this.barrier = [0, 0, 0, false];
        this.audit.push("TransitionAccepted");
        break;
      case "timers":
        this.timers.once = ["Fired", TICK];
        this.timers.cron = ["Scheduled", TICK * 2];
        this.signals["timer:4:once/60000000000"] = ["wake", "Pending"];
        this.signals["timer:4:cron/60000000000"] = ["wake", "Pending"];
        this.audit.push("TimerFired", "TimerFired");
        break;
      case "catchup":
        this.timers.cron = ["Scheduled", TICK * 3];
        this.signals["timer:4:cron/120000000000"] = ["wake", "Pending"];
        this.audit.push("TimerFired");
        break;
      case "take-charge":
      case "take-ship": {
        const key = name === "take-charge" ? CHARGE : SHIP;
        this.intents[key] = ["InFlight", this.intents[key]![1] + 1, 0];
        break;
      }
      case "paid":
        this.intents[CHARGE] = ["Succeeded", 1, 0];
        this.signals[`intent:20:${CHARGE}/1/9:succeeded`] = ["activity.succeeded", "Pending"];
        this.audit.push("ActivityCompleted");
        break;
      case "partial":
        this.children.charge = "Succeeded";
        this.barrier = [1, 0, 0, false];
        break;
      case "dead":
        this.intents[SHIP] = ["DeadLetter", 1, 2];
        this.signals[`intent:18:${SHIP}/1/11:dead_letter`] = ["activity.dead_letter", "Pending"];
        this.audit.push("ActivityDeadLettered");
        break;
      case "complete":
        this.children.ship = "DeadLettered";
        this.barrier = [1, 1, 1, true];
        this.signals["barrier:4:join/rev/1"] = ["joined", "Pending"];
        this.audit.push("BarrierCompleted");
        break;
      case "replay":
        this.intents[SHIP] = ["Pending", 1, 0];
        this.audit.push("DeadLetterReplayed");
        break;
      case "sent":
        this.intents[SHIP] = ["Succeeded", 2, 0];
        this.signals[`intent:18:${SHIP}/2/9:succeeded`] = ["activity.succeeded", "Pending"];
        this.audit.push("ActivityCompleted");
        break;
      case "converge":
        this.children.ship = "Succeeded";
        this.barrier = [2, 0, 2, true];
        this.signals["barrier:4:join/rev/2"] = ["joined", "Pending"];
        this.audit.push("BarrierUpdated");
        break;
      case "migrate":
        this.revision += 1;
        this.audit.push("DefinitionMigrated");
        break;
      case "duplicate":
      case "conflict":
      case "stale":
        break;
      default:
        throw new Error(`unknown expected step: ${name}`);
    }
  }

  verify(rows: Record<string, Array<Record<string, any>>>): void {
    const workflows = unpack(rows.workflows!);
    require(workflows.length === 1, workflows);
    const workflow = workflows[0]!;
    require(
      workflow.workflow_id === "batch" &&
        workflow.dedupe_key === "order-1" &&
        toBigInt(workflow.revision) === BigInt(this.revision) &&
        workflow.state_json === this.state,
      workflow,
    );
    require(rows.queues!.length === 0, rows.queues);

    const audit = unpack(rows.audit_log!).sort((a, b) =>
      toBigInt(a.seq) < toBigInt(b.seq) ? -1 : toBigInt(a.seq) > toBigInt(b.seq) ? 1 : 0,
    );
    const actualAudit = audit.map((x) => [Number(x.seq), x.workflow_id, x.kind]);
    const wantAudit = this.audit.map((kind, idx) => [idx + 1, "batch", kind]);
    require(canonical(actualAudit) === canonical(wantAudit), audit);

    const intents = unpack(rows.intents!);
    const actualIntents: Record<string, [string, number, number]> = {};
    for (const x of intents) {
      actualIntents[x.idempotency_key] = [x.status, Number(x.attempt), Number(x.retry_attempt)];
    }
    require(canonical(actualIntents) === canonical(this.intents), intents);
    for (const x of intents) {
      require(
        x.workflow_id === "batch" &&
          toBigInt(x.workflow_revision) === 1n &&
          x.payload_json === '{"amount":12}',
        x,
      );
      const wantPair = x.idempotency_key === CHARGE ? [0, "charge"] : [1, "ship"];
      require(Number(x.cmd_index) === wantPair[0] && x.activity_name === wantPair[1], x);
      require(x.lease_owner === (x.status === "InFlight" ? "worker" : ""), x);
      if (x.status === "Succeeded") {
        require(x.output_json === "42", x);
      }
    }

    const signals = unpack(rows.signals!);
    require(
      signals.length === Object.keys(this.signals).length &&
        signals.every((x) => x.workflow_id === "batch"),
      signals,
    );
    const actualSignals: Record<string, [string, string]> = {};
    for (const x of signals) {
      actualSignals[x.signal_id] = [x.signal_name, x.status];
      require(x.lease_owner === (x.status === "InFlight" ? "worker" : ""), x);
      if (String(x.signal_id).startsWith("intent:")) {
        const payload = parseJsonStrict(x.payload_json) as Record<string, any>;
        require(Object.prototype.hasOwnProperty.call(this.intents, payload.idempotency_key), x);
        require(payload.payload_json === '{"amount":12}', x);
        const parts = String(x.signal_id).split("/");
        const attemptStr = parts[parts.length - 2]!;
        const origin = parts.slice(0, -2).join("/");
        require(Number.parseInt(attemptStr, 10) === payload.attempt, x);
        const firstColon = origin.indexOf(":");
        const secondColon = origin.indexOf(":", firstColon + 1);
        require(origin.slice(secondColon + 1) === payload.idempotency_key, x);
      }
    }
    require(canonical(actualSignals) === canonical(this.signals), signals);

    const actualTimers: Record<string, [string, number]> = {};
    for (const x of unpack(rows.timers!)) {
      actualTimers[x.timer_id] = [x.status, Number(x.fire_at_ns)];
    }
    require(canonical(actualTimers) === canonical(this.timers), actualTimers);

    const actualChildren: Record<string, string> = {};
    for (const x of rows.barrier_children!) {
      actualChildren[x.child_workflow_id] = x.outcome;
    }
    require(canonical(actualChildren) === canonical(this.children), actualChildren);

    if (this.barrier === null) {
      require(rows.barriers!.length === 0, rows.barriers);
    } else {
      const barriers = unpack(rows.barriers!);
      require(barriers.length === 1, barriers);
      const barrier = barriers[0]!;
      require(
        barrier.parent_workflow_id === "batch" &&
          Number(barrier.total) === 2 &&
          Number(barrier.failed) === 0,
        barrier,
      );
      require(
        Number(barrier.succeeded) === this.barrier[0] &&
          Number(barrier.dead_lettered) === this.barrier[1] &&
          Number(barrier.revision) === this.barrier[2] &&
          Boolean(barrier.completed) === this.barrier[3],
        barrier,
      );
    }
  }
}

export class Gateway {
  path: string;
  provider: string;

  constructor(folder: string) {
    this.path = join(folder, "authority.db");
    this.provider = join(folder, "provider.db");
    const auth = new Database(this.path, { create: true });
    try {
      auth.exec(`
        CREATE TABLE authority(scope TEXT, op TEXT, payload TEXT,
            PRIMARY KEY(scope, op)) WITHOUT ROWID;
        CREATE TABLE reviews(scope TEXT, op TEXT, run TEXT, command TEXT,
            attempt INTEGER, decision TEXT);
      `);
    } finally {
      auth.close();
    }
    const prov = new Database(this.provider, { create: true });
    try {
      prov.exec(`
        CREATE TABLE requests(scope TEXT, op TEXT, tick INTEGER);
        CREATE TABLE captures(scope TEXT, op TEXT, tick INTEGER,
            amount INTEGER, receipt INTEGER PRIMARY KEY);
        CREATE TABLE replies(receipt INTEGER);
      `);
    } finally {
      prov.close();
    }
  }

  reserve(run: string, intent: Record<string, any>): "send" | "park" | "conflict" {
    const raw: string = intent.payload_json;
    const data = JSON.parse(raw);
    const db = new Database(this.path);
    try {
      db.exec("BEGIN IMMEDIATE");
      try {
        const res = db
          .query("INSERT INTO authority VALUES (?,?,?) ON CONFLICT(scope,op) DO NOTHING")
          .run(data.scope, data.operation, raw);
        const priorRow = db
          .query("SELECT payload FROM authority WHERE scope=? AND op=?")
          .get(data.scope, data.operation) as { payload: string };
        const decision: "send" | "park" | "conflict" =
          res.changes > 0 ? "send" : priorRow.payload === raw ? "park" : "conflict";
        db.query("INSERT INTO reviews VALUES (?,?,?,?,?,?)").run(
          data.scope,
          data.operation,
          run,
          intent.idempotency_key,
          Number(intent.attempt),
          decision,
        );
        db.exec("COMMIT");
        return decision;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    } finally {
      db.close();
    }
  }

  capture(intent: Record<string, any>, tick: number, loseReply = false): number | null {
    const data = JSON.parse(intent.payload_json);
    const db = new Database(this.provider);
    try {
      db.exec("BEGIN IMMEDIATE");
      try {
        db.query("INSERT INTO requests VALUES (?,?,?)").run(data.scope, data.operation, tick);
        const prev = db
          .query("SELECT receipt FROM captures WHERE scope=? AND op=? AND tick>?")
          .get(data.scope, data.operation, tick - 10) as { receipt: number } | null;
        let receipt: number;
        if (prev) {
          receipt = prev.receipt;
        } else {
          const maxRow = db
            .query("SELECT coalesce(max(receipt),41)+1 AS r FROM captures")
            .get() as { r: number };
          receipt = maxRow.r;
          db.query("INSERT INTO captures VALUES (?,?,?,?,?)").run(
            data.scope,
            data.operation,
            tick,
            data.amount,
            receipt,
          );
        }
        if (!loseReply) {
          db.query("INSERT INTO replies VALUES (?)").run(receipt);
          db.exec("COMMIT");
          return receipt;
        }
        db.exec("COMMIT");
        return null;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    } finally {
      db.close();
    }
  }

  inspect(table: "authority" | "reviews" | "requests" | "captures" | "replies"): unknown[][] {
    const dbPath = table === "authority" || table === "reviews" ? this.path : this.provider;
    const db = new Database(dbPath, { readonly: true, safeIntegers: true });
    try {
      const rows = db.query(`SELECT * FROM ${table}`).values();
      return rows.map((row) => row.map(normalizeInt));
    } finally {
      db.close();
    }
  }
}

export function buildFaultWriter(
  folder: string,
  legacy = false,
  options: { transform?: (src: string, legacy: boolean) => string } = {},
): string {
  const dest = join(folder, legacy ? "old" : "candidate");
  mkdirSync(dest, { recursive: true });

  let demo: string;
  if (legacy) {
    const archive = Bun.spawnSync(
      [
        "git",
        "archive",
        OLD_COMMIT,
        "workspace.blood",
        "package.lock",
        "state",
        "workflow",
        "patterns",
        "stores",
        "runner",
        "ops",
        "examples",
        "bench",
        "sim-core",
        "sim-wasm",
        "sim",
      ],
      { cwd: ROOT, stdout: "pipe", stderr: "pipe" },
    );
    require(
      archive.exitCode === 0,
      `git archive failed: ${new TextDecoder().decode(archive.stderr ?? new Uint8Array())}`,
    );
    const untar = Bun.spawnSync(["tar", "-xf", "-"], {
      cwd: dest,
      stdin: archive.stdout,
      stdout: "pipe",
      stderr: "pipe",
    });
    require(
      untar.exitCode === 0,
      `tar failed: ${new TextDecoder().decode(untar.stderr ?? new Uint8Array())}`,
    );
    demo = join(dest, "examples/demo");
  } else {
    for (const name of ["workspace.blood", "package.lock", "blood-lint.json"] as const) {
      copyFileSync(join(ROOT, name), join(dest, name));
    }
    for (const name of [
      "packages",
      "apps/demo",
      "apps/cli",
      "apps/bench",
      "apps/dev-cli",
      "apps/sim",
    ] as const) {
      cpSync(join(ROOT, name), join(dest, name), { recursive: true });
    }
    demo = join(dest, "apps/demo");
  }

  renameSync(demo, join(dest, "unused-demo"));
  mkdirSync(demo, { recursive: true });
  copyFileSync(join(dest, "unused-demo/package.blood"), join(demo, "package.blood"));

  let src = readFileSync(findFixture("fault_writer.blood.in"), "utf8");
  if (options.transform) {
    src = options.transform(src, legacy);
  }
  if (legacy) {
    src = src.replaceAll(', std.sys.Env.var("FAULT_UPGRADE").is_some()', "");
    src = src.replaceAll("ack_signal: .Some(approval)", "ack_signal_id: .Some(approval.signal_id)");
    const start = src.indexOf("        // Candidate operations");
    const end = src.indexOf(
      '        _ => fail flatline.workflow.StoreError.InvalidState { detail: "unknown fault step" }',
      start,
    );
    require(start >= 0 && end >= 0, "missing candidate operations block in fault_writer.blood.in");
    src = src.slice(0, start) + src.slice(end);
  }
  writeFileSync(join(demo, "main.blood"), src, "utf8");
  if (!legacy) {
    copyFileSync(findFixture("fault_race.blood.in"), join(demo, "race.blood"));
  }
  copyFileSync(findFixture("fault_saga.blood.in"), join(demo, "recovery.blood"));
  const machine = readFileSync(
    join(ROOT, "packages/stores/conformance/suites/faults/fault_order.blood"),
    "utf8",
  );
  writeFileSync(
    join(demo, "order.blood"),
    machine.replace("namespace flatline.store.conformance", "namespace flatline.example.demo"),
    "utf8",
  );

  const checkProc = Bun.spawnSync(
    ["blood", "--frozen", "--json", "check", relative(dest, join(demo, "main.blood"))],
    { cwd: dest, stdout: "pipe", stderr: "pipe", timeout: 300_000 },
  );
  const report = JSON.parse(new TextDecoder().decode(checkProc.stdout ?? new Uint8Array()));
  if (checkProc.exitCode !== 0) {
    throw new Error(JSON.stringify(report.diagnostics ?? report));
  }
  require(report.ok && (!report.diagnostics || report.diagnostics.length === 0), report.diagnostics);

  const binary = join(dest, "writer");
  const built = Bun.spawnSync(
    ["blood", "--frozen", "build", "flatline.example.demo.main", "-o", binary],
    { cwd: dest, stdout: "pipe", stderr: "pipe", timeout: 300_000 },
  );
  require(
    built.exitCode === 0,
    `blood build failed: ${new TextDecoder().decode(built.stderr ?? new Uint8Array())}`,
  );
  console.log(
    canonical({
      legacy,
      wait_cut: false,
      boundary_clock: false,
      evaluated: report.evaluated,
      sha256: createHash("sha256").update(readFileSync(binary)).digest("hex"),
    }),
  );
  return binary;
}

export async function inject(trial: Trial, step: string, stops: number[]): Promise<void> {
  for (const ordinal of stops) {
    const before = trial.state(ordinal);
    const marker = await trial.kill(step);
    require(
      trial.url ? marker.includes("fault-probe") : marker === "BACKEND Error.Constraint",
      [step, marker],
    );
    require(canonical(trial.reopenTwice(step)) === canonical(before), [step, ordinal]);
  }
  trial.state(0);
}

export async function catalogue(
  trial: Trial,
  legacy: string | null = null,
): Promise<void> {
  const gateway = new Gateway(trial.folder);
  const candidate = trial.binary;
  if (legacy) {
    trial.binary = legacy;
  }
  await commitStep(trial, "order-new");
  if (!legacy) {
    trial.setup();
    await inject(trial, "order-ship", [1]);
  }
  require((await trial.kill("order-ship")) === "rejected-shipment forbidden 0 []", "order-ship");
  const denied = trial.reopenTwice("denied");
  require(
    denied.intents!.length === 0 &&
      denied.signals!.length === 0 &&
      gateway.inspect("requests").length === 0,
    "denied side effects",
  );
  require(toBigInt(unpack(denied.workflows!)[0]!.revision) === 0n, "denied revision");
  require((await trial.kill("order-refresh")) === "accepted 1 []", "order-refresh");
  const accepted = trial.reopenTwice("self-transition");
  require(toBigInt(unpack(accepted.workflows!)[0]!.revision) === 1n, "self-transition revision");
  require(denied.workflows![0]!.state_json === accepted.workflows![0]!.state_json, "state changed");

  let payment: string;
  if (!legacy) {
    await inject(trial, "order-pay", [1, 2, 3, 4, 5]);
    require(gateway.inspect("requests").length === 0, "requests before pay");
    const results = (await Promise.all([trial.kill("order-pay"), trial.kill("order-pay")])).sort();
    const acceptedList = results.filter((r) => r.startsWith("accepted "));
    require(acceptedList.length === 1, results);
    payment = acceptedList[0]!;
    const remaining = results.filter((r) => r !== payment);
    require(
      remaining.length === 1 &&
        (remaining[0] === "CONFLICT" || remaining[0] === "ignored-already paid 2 []"),
      results,
    );
  } else {
    payment = await trial.kill("order-pay");
  }

  const keys = ["5:batch/2/0/4:exit", "5:batch/2/1/4:book", "5:batch/2/2/5:enter"];
  const payParts = payment.split(" ");
  const payJson = payment.slice(payParts[0]!.length + 1 + payParts[1]!.length + 1);
  require(
    payment.startsWith("accepted 2 ") && canonical(JSON.parse(payJson)) === canonical(keys),
    payment,
  );
  const paid = trial.reopenTwice("paid");
  require((await trial.kill("order-pay")) === "ignored-already paid 2 []", "duplicate pay");
  const duplicate = trial.reopenTwice("duplicate");
  require(
    canonical(duplicate.intents) === canonical(paid.intents) &&
      canonical(duplicate.workflows) === canonical(paid.workflows),
    "duplicate pay mutated journal",
  );
  const intentSummary = unpack(paid.intents!)
    .map((i) => [Number(i.cmd_index), i.payload_json, i.idempotency_key])
    .sort((a, b) => Number(a[0]) - Number(b[0]));
  require(
    canonical(intentSummary) ===
      canonical([
        [0, "0", keys[0]],
        [1, "10", keys[1]],
        [2, "1", keys[2]],
      ]),
    intentSummary,
  );

  trial.env.FAULT_KEY = keys[1]!;
  trial.env.FAULT_REFERENCE = "shop/catalogue-book/42";
  const pending = await commitStep(trial, "saga-claim");
  const books = unpack(pending.intents!).filter((r) => r.activity_name === "book");
  require(books.length === 1, books);
  const book = books[0]!;
  require(book.status === "InFlight" && toBigInt(book.attempt) === 1n, book);
  const request = {
    ...book,
    payload_json: JSON.stringify({
      scope: "shop",
      operation: "catalogue-book",
      amount: Number.parseInt(book.payload_json, 10),
    }),
  };
  require(gateway.reserve("order", request) === "send", "reserve book");
  require(gateway.capture(request, 0, true) === null, "capture lost reply");

  if (legacy) {
    trial.binary = candidate;
    trial.env.FAULT_UPGRADE = "isolated";
    trial.read();
    delete trial.env.FAULT_UPGRADE;
    const before = trial.reopenTwice("import");
    require(toBigInt(before.workflows![0]!.definition_version) === 0n, "def version");
    const mapped = await commitStep(trial, "migrate");
    require(canonical(mapped.intents) === canonical(before.intents), "migrate changed intents");
  }

  // Explicitly report uncertainty using the original attempt and owner.
  const parked = await commitStep(trial, "park");
  require((await trial.kill("saga-claim")) === "NOT-CLAIMABLE", "parked claimable");
  require(canonical(await commitStep(trial, "recover")) === canonical(parked), "recover changed parked");
  require(
    canonical(gateway.inspect("captures")) === canonical([["shop", "catalogue-book", 0, 10, 42]]),
    "captures mismatch",
  );
  const reviewed = await commitStep(trial, "review");
  require(
    canonical(
      reviewed.intents!.filter((x) => x.activity_name === "book").map((x) => x.output_json),
    ) === canonical(["42"]),
    "review output mismatch",
  );
  require(
    gateway.inspect("requests").length === 1 && gateway.inspect("replies").length === 0,
    "unexpected extra provider traffic",
  );
}
