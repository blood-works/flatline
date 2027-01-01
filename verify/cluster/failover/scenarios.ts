/** Live failover rehearsal Probe and scenario drivers (takeover, late, occurrence). */
import {
  closeSync,
  fsyncSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { parseJsonStrict } from "../../verdicts/history-verdict.ts";
import {
  CHARGE,
  deepEqual,
  Gateway,
  LineChild,
  sha256Hex,
  TICK,
  Trial,
  unpack,
} from "../cluster-harness.ts";
import { checkIntent, checkLease, checkLedger, payment, timer } from "./assertions.ts";
import { assertEq, type FailoverCase } from "./types.ts";

export class Probe extends Trial {
  readonly events: Array<Record<string, any>> = [];
  readonly start: bigint;
  readonly bank: Gateway;

  constructor(folder: string, binary: string, url: string | null) {
    if (url && new URL(url).hostname !== "127.0.0.1") {
      throw new Error("Only the disposable loopback server is supported");
    }
    super(folder, binary, url);
    this.start = process.hrtime.bigint();
    this.bank = new Gateway(folder);
  }

  record(event: string, fields: Record<string, any> = {}): void {
    const entry = {
      ns: Number(process.hrtime.bigint() - this.start),
      event,
      ...fields,
    };
    this.events.push(entry);
    // This witness is outside both the provider and workflow databases.
    const fd = openSync(join(this.folder, "witness.jsonl"), "a");
    try {
      writeSync(fd, `${JSON.stringify(entry)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }

  async withWorker<T>(
    step: string,
    now: number,
    owner = "old",
    fn: (child: LineChild) => Promise<T>,
  ): Promise<{ result: T; code: number }> {
    const env = {
      ...this.env,
      FAULT_STEP: step,
      FAULT_OWNER: owner,
      FAULT_NOW: String(now),
    };
    const child = new LineChild([this.binary], { cwd: this.folder, env });
    this.record(step, { pid: child.pid, owner, clock: now });
    let result!: T;
    let code: number;
    try {
      result = await fn(child);
    } finally {
      if (child.proc.exitCode === null) {
        child.kill("SIGKILL");
      }
      code = await child.waitExit(10_000);
      this.record("exit", { pid: child.pid, code });
    }
    assertEq(code === -9 || code === 0, `unexpected worker exit code ${code}`);
    return { result, code };
  }

  async expectMarker(child: LineChild, expected: string, resume = false): Promise<void> {
    if (resume) child.write("1");
    const result = await child.readMarker(30_000);
    this.record("result", { pid: child.pid, result });
    if (expected === "BACKEND") {
      assertEq(result.startsWith("BACKEND "), result);
      assertEq(
        this.url ? result.includes("fault-probe") : result === "BACKEND Error.Constraint",
        result,
      );
    } else {
      assertEq(result === expected, `${result} !== ${expected}`);
    }
  }

  async op(
    name: string,
    now = 100,
    owner = "old",
    expected = "COMMIT",
    cut = false,
  ): Promise<void> {
    const { code } = await this.withWorker(name, now, owner, async (child) => {
      await this.expectMarker(child, expected);
      if (!cut) {
        child.closeStdin();
        const exitCode = await child.waitExit(10_000);
        assertEq(exitCode === 0, `expected exit 0 for ${name}, got ${exitCode}`);
        this.record("reply", { pid: child.pid, step: name, result: expected });
      }
    });
    if (cut) {
      assertEq(code === -9, `expected cut SIGKILL (-9), got ${code}`);
    }
  }

  journal(label: string): Record<string, Array<Record<string, any>>> {
    const before = this.state();
    assertEq(deepEqual(this.reopenTwice(label), before), label);
    const rows: Record<string, Array<Record<string, any>>> = {};
    for (const [k, v] of Object.entries(before)) {
      if (k !== "fault_log") {
        rows[k] = unpack(v);
      }
    }
    rows.audit_log.sort((a, b) => Number(a.seq) - Number(b.seq));
    this.record(label, { journal: rows, ledger: this.ledger() });
    return rows;
  }

  ledger(): Record<string, unknown[][]> {
    return {
      reviews: this.bank.inspect("reviews"),
      requests: this.bank.inspect("requests"),
      captures: this.bank.inspect("captures"),
      replies: this.bank.inspect("replies"),
    };
  }

  async sendRequest(
    child: LineChild,
    tick: number,
    attempt: number,
    lost = false,
  ): Promise<void> {
    child.write("1");
    const message = await child.readMarker(30_000);
    assertEq(message.startsWith("REQUEST "), message);
    const row = parseJsonStrict(message.slice("REQUEST ".length)) as Record<string, any>;
    this.record("request", { pid: child.pid, tick, command: row });
    checkIntent(row, "InFlight", attempt);
    assertEq(this.bank.reserve("batch", row) === "send", "bank reserve");
    const receipt = this.bank.capture(row, tick, lost);
    assertEq(receipt === (lost ? null : 42), "bank capture");
    checkLedger(this.ledger(), tick, attempt, lost);
  }
}

async function park(p: Probe): Promise<Record<string, Array<Record<string, any>>>> {
  await p.op("recover", 220, "new");
  const parked = p.journal("expired");
  payment(parked, "UnknownOutcome", 1);
  await p.op("claim", 221, "new", "NOT-CLAIMABLE");
  await p.op("recover", 222, "new");
  assertEq(deepEqual(p.journal("no automatic retry"), parked), "no automatic retry");
  return parked;
}

async function takeover(p: Probe): Promise<void> {
  // C094, R02–05. Fail the last keepalive while the provider remains open.
  await p.op("start");
  await p.op("claim");
  p.setup();
  p.state(1);
  const initial = p.journal("old claim");
  checkLease(initial.intents[0], 1, 100);
  await p.op("send", 101, "old", "BACKEND", true);
  assertEq(deepEqual(initial, p.journal("failed final check")), "failed final check");
  p.state(0);
  await p.op("heartbeat", 110);
  assertEq(deepEqual(p.state().fault_log, [{ w: "intents" }]), "heartbeat fault log");
  const lease = p.journal("last lease");
  checkLease(lease.intents[0], 1, 110);
  let winner!: Record<string, Array<Record<string, any>>>;
  await p.withWorker("cached", 111, "old", async (old) => {
    await p.expectMarker(old, "CACHED 1 1 old");
    for (const [clock, reason] of [
      [109, "lease clock moved backwards"],
      [211, "activity lease expired"],
    ] as const) {
      await p.op("send", clock, "old", `INVALID ${reason}`);
      assertEq(deepEqual(p.journal(reason), lease), reason);
    }
    await park(p);
    checkLedger(p.ledger());
    await p.op("negative", 223, "reviewer");
    await p.op("claim", 224, "new");
    await p.withWorker("send", 225, "new", async (newer) => {
      await p.expectMarker(newer, "READY");
      await p.sendRequest(newer, 225, 2);
      await p.expectMarker(newer, "COMMIT", true);
    });
    await p.op("lookup", 226, "new", `FOUND ${CHARGE} 2 42`);
    const paid = p.journal("ambiguous settlement");
    payment(paid, "Succeeded", 2);
    checkLedger(p.ledger(), 225, 2);
    await p.op("claim", 226, "new", "NOT-CLAIMABLE");
    assertEq(deepEqual(p.journal("blocked resend"), paid), "blocked resend");
    await p.op("finish", 227, "new");
    winner = p.journal("winner");
    payment(winner, "Succeeded", 2, true);
    await p.expectMarker(old, "STALE 1 2", true);
    await p.expectMarker(old, "CONFLICT");
  });
  assertEq(deepEqual(p.journal("stale decision refused"), winner), "stale decision refused");
  checkLedger(p.ledger(), 225, 2);
}

async function late(p: Probe, mode: "kill" | "receipt" | "lost"): Promise<void> {
  // R02/R03. Suspend immediately after the final successful heartbeat.
  await p.op("start");
  await p.op("claim");
  const lost = mode === "lost";
  const tick = mode === "kill" ? 111 : 223;
  let parked!: Record<string, Array<Record<string, any>>>;
  await p.withWorker("send", 110, "old", async (old) => {
    await p.expectMarker(old, "READY");
    if (mode !== "kill") {
      parked = await park(p);
      checkLedger(p.ledger());
    }
    await p.sendRequest(old, tick, 1, lost);
    if (mode === "receipt") {
      await p.expectMarker(old, "INVALID intent is not in flight", true);
    }
  });
  if (mode === "kill") {
    parked = await park(p);
  }
  assertEq(deepEqual(p.journal("before explicit review"), parked), "before explicit review");
  checkLedger(p.ledger(), tick, 1, lost);
  await p.op("review", 224, "reviewer");
  const paid = p.journal("reviewed");
  payment(paid, "Succeeded", 1);
  await p.op("claim", 225, "new", "NOT-CLAIMABLE");
  assertEq(deepEqual(p.journal("no resend"), paid), "no resend");
  checkLedger(p.ledger(), tick, 1, lost);
}

async function occurrence(p: Probe): Promise<void> {
  // C095, R02, R04. Abort after the outbox insert, then lose a reply
  // after COMMIT. Repeat the same tick, never the next occurrence.
  await p.op("schedule");
  p.setup();
  p.state(2);
  const due = p.journal("acknowledged timer");
  timer(due, false);
  await p.op("fire", TICK, "old", "BACKEND", true);
  assertEq(deepEqual(p.journal("rollback"), due), "rollback");
  p.state(0);
  await p.op("fire", TICK, "old", "FIRED 1", true);
  assertEq(
    deepEqual(
      p.state().fault_log.map((r) => r.w).sort(),
      ["audit_log", "signals", "timers"],
    ),
    "fire fault_log",
  );
  const fired = p.journal("reply lost");
  timer(fired, true);
  await p.op("fire", TICK, "new", "FIRED 0");
  assertEq(deepEqual(p.journal("repeated tick"), fired), "repeated tick");
  await p.op("receive", TICK, "old", "CLAIMED 1");
  const old = p.journal("first claim");
  timer(old, true, 1);
  p.rememberApproval(p.state(), `timer:4:cron/${TICK}`);
  p.state(1);
  await p.op("ack", TICK + 1, "old", "BACKEND", true);
  assertEq(deepEqual(p.journal("aborted ack"), old), "aborted ack");
  p.state(0);
  await p.op("receive", TICK + 101, "new", "CLAIMED 1");
  const newer = p.journal("replacement claim");
  timer(newer, true, 2);
  await p.op("ack", TICK + 102, "old", "INVALID stale signal claim");
  assertEq(deepEqual(p.journal("stale ack"), newer), "stale ack");
  p.rememberApproval(p.state(), `timer:4:cron/${TICK}`);
  p.state(0);
  await p.op("ack", TICK + 103, "new", "COMMIT", true);
  assertEq(deepEqual(p.state().fault_log, [{ w: "signals" }]), "ack fault_log");
  const done = p.journal("committed ack");
  timer(done, true, 2, true);
  await p.op("receive", TICK + 204, "new", "CLAIMED 0");
  assertEq(deepEqual(p.journal("drained"), done), "drained");
  checkLedger(p.ledger());
}

export async function exercise(
  binary: string,
  caseName: FailoverCase,
  url: string | null = null,
): Promise<Array<Record<string, any>>> {
  const folder = mkdtempSync(join(tmpdir(), "fl37-"));
  try {
    const p = new Probe(folder, binary, url);
    p.record("local", {
      case: caseName,
      store: url ? "pg" : "sqlite",
      database: url ? new URL(url).pathname.slice(1) : basename(folder),
      binary: sha256Hex(readFileSync(binary)),
    });
    await p.op("create");
    if (caseName === "takeover") {
      await takeover(p);
    } else if (caseName === "occurrence") {
      await occurrence(p);
    } else {
      await late(p, caseName);
    }
    const witness = readFileSync(join(p.folder, "witness.jsonl"), "utf8")
      .split(/\r?\n/)
      .filter((line) => line.length > 0)
      .map((line) => parseJsonStrict(line) as Record<string, any>);
    assertEq(deepEqual(witness, p.events), "witness mismatch");
    return witness;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
