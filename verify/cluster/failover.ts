#!/usr/bin/env bun
/** FL-37 local fault rehearsal. No hosted targets or actual promotion. */
import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  cpSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

import { canonical, parseJsonStrict, toBigInt } from "../verdicts/history-verdict.ts";
import {
  CHARGE,
  deepEqual,
  Gateway,
  LineChild,
  ROOT,
  sha256Hex,
  TICK,
  Trial,
  unpack,
} from "./cluster-harness.ts";

export const CASES = ["takeover", "kill", "receipt", "lost", "occurrence"] as const;
export type FailoverCase = (typeof CASES)[number];

class FailoverAssertionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FailoverAssertionError";
  }
}

function assertEq(ok: unknown, message: string): asserts ok {
  if (!ok) {
    throw new FailoverAssertionError(message);
  }
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function build(dest: string): string {
  for (const name of ["workspace.blood", "package.lock", "blood-lint.json"]) {
    copyFileSync(join(ROOT, name), join(dest, name));
  }
  for (const name of ["packages", "apps/cli", "apps/bench", "apps/dev-cli", "apps/sim"]) {
    cpSync(join(ROOT, name), join(dest, name), { recursive: true });
  }
  const demo = join(dest, "apps/demo");
  mkdirSync(demo, { recursive: true });
  copyFileSync(join(ROOT, "apps/demo/package.blood"), join(demo, "package.blood"));
  copyFileSync(resolve(import.meta.dir, "failover.blood.in"), join(demo, "main.blood"));

  // Same test clock switch as fault_expiry.install_boundary_clock. Never
  // change server time, network configuration or the checkout's adapter.
  const pg = join(dest, "packages/stores/pg/store.blood");
  const src = readFileSync(pg, "utf8");
  const sw = "priv injected_clock: bool = false";
  assertEq(src.split(sw).length - 1 === 1, "missing injected_clock switch");
  writeFileSync(pg, src.replace(sw, "priv injected_clock: bool = true"));

  for (const command of ["check", "lint"] as const) {
    const run = Bun.spawnSync(["blood", "--frozen", "--json", command, "apps/demo/main.blood"], {
      cwd: dest,
      stdout: "pipe",
      stderr: "pipe",
    });
    const result = JSON.parse(run.stdout.toString("utf8"));
    if (run.exitCode !== 0 || result.ok === false || (result.count ?? 0) > 0) {
      throw new Error(JSON.stringify(result.diagnostics ?? result));
    }
    console.log(command, result.evaluated);
  }
  const binary = join(dest, "writer");
  const built = Bun.spawnSync(
    ["blood", "--frozen", "build", "flatline.example.demo.main", "-o", binary],
    { cwd: dest, stdout: "pipe", stderr: "pipe" },
  );
  if (built.exitCode !== 0) {
    throw new Error(`blood build failed: ${built.stderr.toString()}`);
  }
  console.log("writer", sha256Hex(readFileSync(binary)));
  return binary;
}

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

export function checkLedger(
  ledger: Record<string, unknown[][]>,
  tick: number | null = null,
  attempt = 1,
  lost = false,
): void {
  const identity = ["shop", "order-1"];
  assertEq(
    deepEqual(ledger.requests, tick === null ? [] : [[...identity, tick]]),
    "requests",
  );
  assertEq(
    deepEqual(ledger.captures, tick === null ? [] : [[...identity, tick, 12, 42]]),
    "captures",
  );
  assertEq(
    deepEqual(ledger.replies, tick === null || lost ? [] : [[42]]),
    "replies",
  );
  assertEq(
    deepEqual(
      ledger.reviews,
      tick === null ? [] : [[...identity, "batch", CHARGE, attempt, "send"]],
    ),
    "reservation",
  );
}

export function checkIntent(row: Record<string, any>, status: string, attempt: number): void {
  assertEq(
    deepEqual(
      [row.workflow_id, row.workflow_revision, row.cmd_index, row.activity_name, row.idempotency_key],
      ["batch", 1, 0, "charge", CHARGE],
    ),
    "stable key",
  );
  assertEq(row.payload_json === '{"scope":"shop","operation":"order-1","amount":12}', "payload");
  assertEq(deepEqual([row.status, row.attempt, row.retry_attempt], [status, attempt, 0]), "disposition");
  assertEq(row.output_json === (status === "Succeeded" ? "42" : ""), "receipt");
  if (status !== "InFlight") {
    assertEq(deepEqual([row.lease_owner, row.lease_expires_at_ns], ["", 0]), "lease");
  }
}

export function checkLease(row: Record<string, any>, attempt: number, stamp: number): void {
  checkIntent(row, "InFlight", attempt);
  const owner = attempt === 1 ? "old" : "new";
  assertEq(
    deepEqual(
      [row.lease_owner, row.updated_at_ns, row.lease_expires_at_ns],
      [owner, stamp, stamp + 100],
    ),
    "lease witness",
  );
}

function auditCheck(rows: Record<string, Array<Record<string, any>>>, kinds: string[]): void {
  assertEq(
    deepEqual(
      rows.audit_log.map((a) => [a.seq, a.workflow_id, a.kind]),
      kinds.map((k, i) => [i + 1, "batch", k]),
    ),
    "audit",
  );
}

export function payment(
  rows: Record<string, Array<Record<string, any>>>,
  status: string,
  attempt: number,
  finished = false,
): void {
  assertEq(rows.workflows.length === 1, "decision");
  const [env] = rows.workflows;
  assertEq(
    deepEqual(
      [env.workflow_id, env.dedupe_key, env.revision, env.state_json],
      ["batch", "order-1", finished ? 2 : 1, finished ? "42" : "1"],
    ),
    "decision",
  );
  assertEq(rows.intents.length === 1, "stable key");
  const [row] = rows.intents;
  checkIntent(row, status, attempt);
  const kinds = ["Initialized", "TransitionAccepted", "LeaseRecovered"];
  const notices: Array<[string, number, string]> = [["unknown_outcome", 1, ""]];
  if (status === "Succeeded") {
    kinds.push("ActivityReconciled");
    const review = JSON.parse(rows.audit_log[3].detail);
    const reference = attempt === 2 ? "sender-retired" : "shop/order-1/42";
    const outcome = attempt === 2 ? "confirmed_not_executed" : "confirmed_succeeded";
    assertEq(review.expected_attempt === 1 && review.outcome === outcome, "review decision");
    assertEq(
      deepEqual(review.evidence, {
        actor: "fixture-reviewer",
        reference,
        late_effect_excluded: attempt === 2,
      }),
      "review",
    );
    if (attempt === 2) {
      kinds.push("ActivityCompleted");
    }
    notices.push(["succeeded", attempt, "42"]);
  }
  if (finished) {
    kinds.push("TransitionAccepted");
  }
  auditCheck(rows, kinds);
  assertEq(rows.signals.length === notices.length, "notification count");
  for (const [tag, n, output] of notices) {
    const matching = rows.signals.filter((s) => s.signal_name === `activity.${tag}`);
    assertEq(matching.length === 1, "notification");
    const [sig] = matching;
    assertEq(
      deepEqual(
        [sig.workflow_id, sig.signal_id, sig.status],
        ["batch", `intent:20:${CHARGE}/${n}/${tag.length}:${tag}`, "Pending"],
      ),
      "notification",
    );
    const body = parseJsonStrict(sig.payload_json) as Record<string, any>;
    checkIntent(body, output ? "Succeeded" : "UnknownOutcome", n);
    assertEq(toBigInt(body.updated_at_ns) === toBigInt(sig.created_at_ns), "notification time");
  }
}

export function timer(
  rows: Record<string, Array<Record<string, any>>>,
  fired: boolean,
  generation = 0,
  processed = false,
): void {
  assertEq(rows.timers.length === 1, "schedule");
  const [item] = rows.timers;
  assertEq(
    deepEqual(
      [item.kind, item.cron_expr, item.cron_missed_policy, item.event_name, item.payload_json],
      ["Cron", "* * * * *", "CatchUp", "wake", ""],
    ),
    "schedule",
  );
  assertEq(
    deepEqual(
      [item.timer_id, item.workflow_id, item.status, item.fire_at_ns],
      ["cron", "batch", "Scheduled", TICK * (fired ? 2 : 1)],
    ),
    "deadline",
  );
  assertEq(rows.signals.length === (fired ? 1 : 0), "timer outbox count");
  auditCheck(rows, fired ? ["Initialized", "TimerFired"] : ["Initialized"]);
  if (fired) {
    const firing = rows.audit_log[rows.audit_log.length - 1];
    assertEq(
      deepEqual([firing.at_ns, firing.event_name, firing.detail], [TICK, "wake", `cron@${TICK}`]),
      "firing audit",
    );
    const [sig] = rows.signals;
    assertEq(
      deepEqual(
        [sig.workflow_id, sig.signal_id, sig.signal_name, sig.created_at_ns],
        ["batch", `timer:4:cron/${TICK}`, "wake", TICK],
      ),
      "occurrence",
    );
    const status = processed ? "Processed" : generation ? "InFlight" : "Pending";
    assertEq(deepEqual([sig.status, sig.claim_generation], [status, generation]), "acknowledgement");
    const claimed = [0, TICK, TICK + 101][generation];
    const expires = generation && !processed ? claimed + 100 : 0;
    assertEq(
      deepEqual(
        [sig.claimed_at_ns, sig.lease_expires_at_ns, sig.processed_at_ns],
        [claimed, expires, processed ? TICK + 103 : 0],
      ),
      "signal lease",
    );
    if (processed) {
      assertEq(sig.processed_by === "new", "ack owner");
    } else if (generation) {
      assertEq(sig.lease_owner === (generation === 1 ? "old" : "new"), "claim owner");
    }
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

async function freeLoopbackPort(): Promise<number> {
  return await new Promise<number>((resolvePort, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      server.close((err) => (err ? reject(err) : resolvePort(port)));
    });
    server.on("error", reject);
  });
}

/** One cached image, a fresh local container and a database per case. */
async function withPostgresDocker<T>(
  socketPath: string,
  colima: boolean,
  fn: (database: (caseName: FailoverCase) => string) => Promise<T>,
): Promise<T> {
  const resolved = realpathSync(socketPath);
  if (!lstatSync(resolved).isSocket()) {
    throw new Error("Docker requires a local Unix socket");
  }
  const name = `fl37-${randomBytes(6).toString("hex")}`;
  const password = randomBytes(16).toString("hex");
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.startsWith("DOCKER_") && !k.startsWith("PG")) {
      env[k] = v;
    }
  }
  const docker = (...args: string[]): string => {
    const proc = Bun.spawnSync(["docker", "--host", `unix://${resolved}`, ...args], {
      env,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 45_000,
    });
    if (proc.exitCode !== 0) {
      throw new Error(`docker ${args.join(" ")} failed: ${proc.stderr.toString()}`);
    }
    return proc.stdout.toString("utf8").trim();
  };

  const container = docker(
    "run",
    "--pull=never",
    "--rm",
    "-d",
    "--name",
    name,
    "-p",
    "127.0.0.1::5432",
    "-e",
    `POSTGRES_PASSWORD=${password}`,
    "postgres:16",
  );
  let tunnel: ReturnType<typeof Bun.spawn> | null = null;
  let sshConfigDir: string | null = null;
  const prevPgPass = process.env.PGPASSWORD;
  try {
    const portLine = docker("port", container, "5432/tcp");
    const [host, rawPort] = portLine.split(":");
    let port = rawPort;
    assertEq(host === "127.0.0.1" && /^\d+$/.test(port), `unexpected docker port: ${portLine}`);
    if (colima) {
      assertEq(
        resolved === realpathSync(join(homedir(), ".colima/default/docker.sock")),
        "colima socket mismatch",
      );
      const local = await freeLoopbackPort();
      sshConfigDir = mkdtempSync(join(tmpdir(), "fl37-ssh-"));
      const cfgPath = join(sshConfigDir, "ssh-config");
      const sshCfg = Bun.spawnSync(["colima", "ssh-config"], { stdout: "pipe", stderr: "pipe" });
      if (sshCfg.exitCode !== 0) {
        throw new Error(`colima ssh-config failed: ${sshCfg.stderr.toString()}`);
      }
      writeFileSync(cfgPath, sshCfg.stdout);
      tunnel = Bun.spawn(
        [
          "ssh",
          "-S",
          "none",
          "-o",
          "ControlMaster=no",
          "-o",
          "ControlPersist=no",
          "-F",
          cfgPath,
          "-o",
          "BatchMode=yes",
          "-o",
          "ExitOnForwardFailure=yes",
          "-N",
          "-L",
          `${host}:${local}:${host}:${port}`,
          "colima",
        ],
        { stdout: "ignore", stderr: "ignore" },
      );
      port = String(local);
      await Bun.sleep(500);
    }

    let readyOut = "";
    let lastErr = "";
    let connected = false;
    for (let i = 0; i < 30; i++) {
      if (tunnel && tunnel.exitCode !== null) {
        throw new Error("Colima port unavailable");
      }
      const ready = Bun.spawnSync(
        [
          "psql",
          "-XAtqw",
          "-h",
          host,
          "-p",
          port,
          "-U",
          "postgres",
          "-d",
          "postgres",
          "-c",
          "SHOW server_version",
        ],
        {
          env: { ...env, PGPASSWORD: password, PGSSLMODE: "disable" },
          stdout: "pipe",
          stderr: "pipe",
          timeout: 5_000,
        },
      );
      if (ready.exitCode === 0) {
        readyOut = ready.stdout.toString("utf8").trim();
        connected = true;
        break;
      }
      lastErr = ready.stderr.toString("utf8");
      await Bun.sleep(500);
    }
    if (!connected) {
      throw new Error(`PostgreSQL startup timed out: ${lastErr}`);
    }

    const sql = (statement: string): string =>
      docker(
        "exec",
        container,
        "psql",
        "-XAtq",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        "postgres",
        "-c",
        statement,
      );

    const version = sql("SHOW server_version");
    assertEq(version.startsWith("16.") && readyOut === version, version);
    console.log("local", name, version);

    const database = (caseName: FailoverCase): string => {
      assertEq((CASES as readonly string[]).includes(caseName), "invalid case");
      const db = `fl37_${caseName}`;
      sql(`CREATE DATABASE ${db}`);
      return `postgres://postgres:${password}@127.0.0.1:${port}/${db}?sslmode=disable`;
    };

    process.env.PGPASSWORD = password;
    return await fn(database);
  } finally {
    if (prevPgPass === undefined) delete process.env.PGPASSWORD;
    else process.env.PGPASSWORD = prevPgPass;
    try {
      if (tunnel) {
        tunnel.kill("SIGTERM");
        await tunnel.exited;
      }
    } finally {
      if (sshConfigDir) rmSync(sshConfigDir, { recursive: true, force: true });
      docker("stop", "-t", "5", container);
    }
  }
}

/** A per-PID transcript alone cannot prove the ordering of two owners. */
export function checkOrder(caseName: FailoverCase, events: Array<Record<string, any>>): void {
  const parkSteps = ["recover", "expired", "claim", "recover", "no automatic retry"];
  let expected: string[];
  if (caseName === "occurrence") {
    expected = [
      "create",
      "schedule",
      "acknowledged timer",
      "fire",
      "rollback",
      "fire",
      "reply lost",
      "fire",
      "repeated tick",
      "receive",
      "first claim",
      "ack",
      "aborted ack",
      "receive",
      "replacement claim",
      "ack",
      "stale ack",
      "ack",
      "committed ack",
      "receive",
      "drained",
    ];
  } else if (caseName === "takeover") {
    expected = [
      "create",
      "start",
      "claim",
      "old claim",
      "send",
      "failed final check",
      "heartbeat",
      "last lease",
      "cached",
      "send",
      "lease clock moved backwards",
      "send",
      "activity lease expired",
      ...parkSteps,
      "negative",
      "claim",
      "send",
      "request",
      "lookup",
      "ambiguous settlement",
      "claim",
      "blocked resend",
      "finish",
      "winner",
      "stale decision refused",
    ];
  } else {
    const send = caseName === "kill" ? ["request", ...parkSteps] : [...parkSteps, "request"];
    expected = [
      "create",
      "start",
      "claim",
      "send",
      ...send,
      "before explicit review",
      "review",
      "reviewed",
      "claim",
      "no resend",
    ];
  }
  const order = events
    .slice(1)
    .filter((e) => e.event !== "exit" && e.event !== "result" && e.event !== "reply")
    .map((e) => e.event);
  assertEq(deepEqual(order, expected), "boundary order");

  // Only the cached reader and the late sender can remain suspended.
  // All synchronous steps must exit before the next step or observation.
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (!("clock" in e)) continue;
    const stream: number[] = [];
    for (let j = 0; j < events.length; j++) {
      if (events[j].pid === e.pid) stream.push(j);
    }
    if (e.event === "cached") {
      assertEq(
        deepEqual(stream, [i, i + 1, events.length - 4, events.length - 3, events.length - 2]),
        "cached return",
      );
    } else if (e.event === "send" && (caseName === "receipt" || caseName === "lost")) {
      const reqIdx = events.findIndex((item) => item.event === "request");
      const tail = Array.from({ length: stream.length - 2 }, (_, k) => reqIdx + k);
      assertEq(deepEqual(stream, [i, i + 1, ...tail]), "late return");
    } else {
      const contiguous = Array.from({ length: stream.length }, (_, k) => i + k);
      assertEq(deepEqual(stream, contiguous), "overlapping operation");
    }
  }
}

/** Bind private markers, delivered replies and lost replies to their sender. */
export function checkProcesses(caseName: FailoverCase, events: Array<Record<string, any>>): void {
  const workers = events.filter((e) => "clock" in e);
  assertEq(new Set(workers.map((w) => w.pid)).size === workers.length, "ambiguous PID");
  const observed: Record<string, Array<[number, string, string[], number]>> = {};
  for (const worker of workers) {
    const name: string = worker.event;
    const stream = events.filter((e) => e.pid === worker.pid);
    const markers = stream.filter((e) => e.event === "result").map((e) => String(e.result));
    const replies = stream.filter((e) => e.event === "reply").map((e) => String(e.result));
    assertEq(markers.length > 0 && stream[stream.length - 1].event === "exit", "incomplete operation");
    const code: number = stream[stream.length - 1].code;
    assertEq(
      (code === 0 || code === -9) &&
        deepEqual(replies, code === 0 ? [markers[markers.length - 1]] : []),
      "reply mismatch",
    );
    if (markers[0].startsWith("BACKEND ")) {
      assertEq(
        events[0].store === "pg"
          ? markers[0].includes("fault-probe")
          : markers[0] === "BACKEND Error.Constraint",
        "wrong fault",
      );
      markers[0] = "ABORT";
    }
    if (!observed[name]) observed[name] = [];
    observed[name].push([worker.clock, worker.owner, markers, code]);
  }

  function expectSteps(name: string, steps: Array<[number, string, string[], number]>): void {
    const actual = observed[name] ?? [];
    delete observed[name];
    assertEq(deepEqual(actual, steps), `${name} timeline`);
  }

  expectSteps("create", [[100, "old", ["COMMIT"], 0]]);
  if (caseName === "occurrence") {
    expectSteps("schedule", [[100, "old", ["COMMIT"], 0]]);
    expectSteps("fire", [
      [TICK, "old", ["ABORT"], -9],
      [TICK, "old", ["FIRED 1"], -9],
      [TICK, "new", ["FIRED 0"], 0],
    ]);
    expectSteps("receive", [
      [TICK, "old", ["CLAIMED 1"], 0],
      [TICK + 101, "new", ["CLAIMED 1"], 0],
      [TICK + 204, "new", ["CLAIMED 0"], 0],
    ]);
    expectSteps("ack", [
      [TICK + 1, "old", ["ABORT"], -9],
      [TICK + 102, "old", ["INVALID stale signal claim"], 0],
      [TICK + 103, "new", ["COMMIT"], -9],
    ]);
  } else {
    expectSteps("start", [[100, "old", ["COMMIT"], 0]]);
    expectSteps("recover", [
      [220, "new", ["COMMIT"], 0],
      [222, "new", ["COMMIT"], 0],
    ]);
    const claims: Array<[number, string, string[], number]> = [
      [100, "old", ["COMMIT"], 0],
      [221, "new", ["NOT-CLAIMABLE"], 0],
    ];
    if (caseName === "takeover") {
      expectSteps("heartbeat", [[110, "old", ["COMMIT"], 0]]);
      expectSteps("cached", [[111, "old", ["CACHED 1 1 old", "STALE 1 2", "CONFLICT"], -9]]);
      expectSteps("send", [
        [101, "old", ["ABORT"], -9],
        [109, "old", ["INVALID lease clock moved backwards"], 0],
        [211, "old", ["INVALID activity lease expired"], 0],
        [225, "new", ["READY", "COMMIT"], -9],
      ]);
      expectSteps("negative", [[223, "reviewer", ["COMMIT"], 0]]);
      expectSteps("lookup", [[226, "new", [`FOUND ${CHARGE} 2 42`], 0]]);
      expectSteps("finish", [[227, "new", ["COMMIT"], 0]]);
      claims.push([224, "new", ["COMMIT"], 0], [226, "new", ["NOT-CLAIMABLE"], 0]);
    } else {
      const lateMarkers = caseName === "receipt" ? ["INVALID intent is not in flight"] : [];
      expectSteps("send", [[110, "old", ["READY", ...lateMarkers], -9]]);
      expectSteps("review", [[224, "reviewer", ["COMMIT"], 0]]);
      claims.push([225, "new", ["NOT-CLAIMABLE"], 0]);
    }
    expectSteps("claim", claims);
  }
  assertEq(Object.keys(observed).length === 0, "extra operation");

  if (caseName !== "occurrence") {
    const reqs = events.filter((e) => e.event === "request");
    assertEq(reqs.length === 1, "request before authority");
    const [request] = reqs;
    const sender = events.filter((e) => e.pid === request.pid);
    assertEq(sender[1]?.result === "READY" && sender[2] === request, "request before authority");
    const revs = workers.filter((w) => w.event === "negative" || w.event === "review");
    assertEq(revs.length === 1, "early review");
    const [review] = revs;
    const parkedEvs = events.filter((e) => e.event === "no automatic retry");
    assertEq(parkedEvs.length === 1, "early review");
    const [parkedEv] = parkedEvs;
    assertEq(toBigInt(parkedEv.ns) < toBigInt(review.ns), "early review");
    if (caseName === "takeover") {
      assertEq(toBigInt(review.ns) < toBigInt(sender[0].ns), "early retry");
    } else {
      assertEq(toBigInt(sender[sender.length - 1].ns) < toBigInt(review.ns), "review before exit");
    }
  }
}

/** Recheck the saved witness. Recovery here ends at a local double reopen. */
export function verify(
  caseName: FailoverCase,
  events: Array<Record<string, any>>,
): Record<string, any> {
  assertEq((CASES as readonly string[]).includes(caseName), "unknown case");
  assertEq(events[0].event === "local" && events[0].case === caseName, "local header");
  for (let i = 1; i < events.length; i++) {
    assertEq(toBigInt(events[i - 1].ns) <= toBigInt(events[i].ns), "event order");
  }
  checkOrder(caseName, events);
  checkProcesses(caseName, events);

  const snapshots: Record<string, Record<string, any>> = {};
  for (const e of events) {
    if ("journal" in e) snapshots[e.event] = e;
  }
  const replies = events
    .filter(
      (e) =>
        e.event === "reply" &&
        (e.result === "COMMIT" || String(e.result).startsWith("FOUND ")),
    )
    .map((e) => String(e.step));
  const requests = events.filter((e) => e.event === "request");
  const results = events.filter((e) => e.event === "result").map((e) => String(e.result));
  const finalEv = events[events.length - 1];
  const ledger = finalEv.ledger as Record<string, unknown[][]>;

  const journal = (name: string): Record<string, Array<Record<string, any>>> =>
    snapshots[name].journal;
  const elapsed = (startEv: Record<string, any>, endName: string): number =>
    round3(Number(toBigInt(snapshots[endName].ns) - toBigInt(startEv.ns)) / 1e6);
  const cut = (name: string, n = 0): Record<string, any> => {
    const step = events.filter((e) => e.event === name)[n];
    const exits = events.filter((e) => e.event === "exit" && e.pid === step.pid);
    assertEq(exits.length === 1 && exits[0].code === -9, "missing cut");
    return exits[0];
  };

  let times: Record<string, number>;
  if (caseName === "occurrence") {
    timer(journal("acknowledged timer"), false);
    assertEq(deepEqual(journal("rollback"), journal("acknowledged timer")), "lost schedule");
    timer(journal("reply lost"), true);
    assertEq(deepEqual(journal("reply lost"), journal("repeated tick")), "duplicate tick");
    timer(journal("first claim"), true, 1);
    assertEq(deepEqual(journal("aborted ack"), journal("first claim")), "partial ack");
    timer(journal("replacement claim"), true, 2);
    assertEq(deepEqual(journal("stale ack"), journal("replacement claim")), "stale ack");
    timer(journal("committed ack"), true, 2, true);
    assertEq(deepEqual(journal("drained"), journal("committed ack")), "lost ack");
    assertEq(requests.length === 0, "unexpected request");
    checkLedger(ledger);
    times = {
      rollback: elapsed(cut("fire"), "rollback"),
      committed: elapsed(cut("fire", 1), "reply lost"),
      ack: elapsed(cut("ack", 2), "committed ack"),
    };
  } else {
    payment(journal("expired"), "UnknownOutcome", 1);
    assertEq(deepEqual(journal("no automatic retry"), journal("expired")), "premature retry");
    assertEq(requests.length === 1, "missing request");
    const [request] = requests;
    const takeoverCase = caseName === "takeover";
    const n = takeoverCase ? 2 : 1;
    const tick = takeoverCase ? 225 : caseName === "kill" ? 111 : 223;
    checkLease(request.command, n, takeoverCase ? 225 : 110);
    checkLedger(ledger, tick, n, caseName === "lost");
    assertEq(request.tick === tick, "request tick");
    assertEq(
      (toBigInt(request.ns) < toBigInt(snapshots.expired.ns)) === (caseName === "kill"),
      "late send",
    );
    if (takeoverCase) {
      for (const [label, stamp] of [
        ["old claim", 100],
        ["last lease", 110],
      ] as const) {
        const intents = journal(label).intents;
        assertEq(intents.length === 1, "lease witness");
        checkLease(intents[0], 1, stamp);
      }
      assertEq(deepEqual(journal("failed final check"), journal("old claim")), "unconfirmed lease");
      for (const label of ["lease clock moved backwards", "activity lease expired"] as const) {
        assertEq(
          results.includes(`INVALID ${label}`) &&
            deepEqual(journal(label), journal("last lease")),
          label,
        );
      }
      assertEq(deepEqual(results.slice(-2), ["STALE 1 2", "CONFLICT"]), "stale writer");
      assertEq(
        replies.indexOf("negative") < replies.indexOf("lookup") &&
          replies.indexOf("lookup") < replies.indexOf("finish"),
        "reply order",
      );
      payment(journal("ambiguous settlement"), "Succeeded", 2);
      assertEq(
        deepEqual(journal("blocked resend"), journal("ambiguous settlement")),
        "resend changed settlement",
      );
      payment(journal("winner"), "Succeeded", 2, true);
      assertEq(deepEqual(journal("winner"), journal("stale decision refused")), "overwritten winner");
      times = { settlement: elapsed(cut("send", 3), "ambiguous settlement") };
    } else {
      assertEq(
        deepEqual(journal("before explicit review"), journal("expired")),
        "unreviewed settlement",
      );
      payment(journal("reviewed"), "Succeeded", 1);
      assertEq(deepEqual(journal("reviewed"), journal("no resend")), "review changed");
      times = { review: elapsed(cut("send"), "reviewed") };
    }
  }

  // Compare each observed cut, including the earlier immutable audit
  // prefix. Agreement at the end alone cannot rule out a lost write.
  let prefix: Array<Record<string, any>> = [];
  const live = new Map<number, Record<string, any>>();
  let seen = false;
  for (const e of events.slice(1)) {
    if ("clock" in e) {
      assertEq(!live.has(e.pid), "overlapping worker");
      live.set(e.pid, e);
    } else if (e.event === "exit") {
      assertEq(live.has(e.pid), "unknown process");
      live.delete(e.pid);
    } else if (e.event === "request") {
      assertEq(live.get(e.pid)?.event === "send" && !seen, "unauthorised request");
      assertEq(live.get(e.pid)?.owner === e.command.lease_owner, "request owner");
      seen = true;
    } else if ("journal" in e) {
      if (seen) {
        assertEq(deepEqual(e.ledger, ledger), "ledger changed");
      } else {
        checkLedger(e.ledger);
      }
      const log = e.journal.audit_log as Array<Record<string, any>>;
      assertEq(deepEqual(log.slice(0, prefix.length), prefix), "lost audit prefix");
      prefix = log;
    } else {
      assertEq((e.event === "result" || e.event === "reply") && live.has(e.pid), "unattributed result");
      if (e.event === "reply") {
        assertEq(e.step === live.get(e.pid)?.event, "wrong reply");
      }
    }
  }
  assertEq(live.size === 0, "unfinished process");
  assertEq(Object.values(times).every((v) => v >= 0), "negative duration");
  return {
    local_reopen_ms: times,
    requests: ledger.requests.length,
    effects: ledger.captures.length,
    receipts: ledger.replies.length,
  };
}

/** Break one observation at a time, requiring the intended rejection. */
export function challenge(
  caseName: FailoverCase,
  events: Array<Record<string, any>>,
): string[] {
  function corrupt(
    label: string,
    opts: {
      change?: (
        rows: Record<string, Record<string, Array<Record<string, any>>>>,
        ledger: Record<string, unknown[][]>,
      ) => void;
      substitute?: readonly [string, string];
      edit?: (altered: Array<Record<string, any>>) => void;
    },
  ): string {
    const altered = structuredClone(events);
    const rows: Record<string, Record<string, Array<Record<string, any>>>> = {};
    for (const e of altered) {
      if ("journal" in e) rows[e.event] = e.journal;
    }
    if (opts.edit) {
      opts.edit(altered);
    } else if (opts.substitute) {
      const [oldVal, newVal] = opts.substitute;
      for (const e of altered) {
        if (e.result === oldVal) e.result = newVal;
      }
    } else if (opts.change) {
      opts.change(rows, altered[altered.length - 1].ledger);
    }
    try {
      verify(caseName, altered);
    } catch (err) {
      if (err instanceof FailoverAssertionError) {
        if (err.message !== label) {
          throw new Error(`Expected refusal "${label}", got "${err.message}"`);
        }
        return label;
      }
      throw err;
    }
    throw new Error(`${caseName} accepted ${label}`);
  }

  if (caseName === "occurrence") {
    return [
      corrupt("schedule", { change: (r) => { r["acknowledged timer"].timers[0].cron_expr = "0 0 * * *"; } }),
      corrupt("signal lease", { change: (r) => { r["replacement claim"].signals[0].claimed_at_ns = TICK; } }),
      corrupt("firing audit", { change: (r) => { r["reply lost"].audit_log.at(-1)!.detail = "other"; } }),
      corrupt("ack timeline", { substitute: ["INVALID stale signal claim", "COMMIT"] }),
      corrupt("lost schedule", { change: (r) => { r.rollback.timers = []; } }),
      corrupt("deadline", { change: (r) => { r["reply lost"].timers[0].fire_at_ns = TICK; } }),
      corrupt("timer outbox count", { change: (r) => { r["reply lost"].signals = []; } }),
      corrupt("timer outbox count", { change: (r) => { r["reply lost"].signals.push(r["reply lost"].signals[0]); } }),
      corrupt("stale ack", { change: (r) => { r["stale ack"].signals[0].status = "Processed"; } }),
      corrupt("ack owner", { change: (r) => { r["committed ack"].signals[0].processed_by = "old"; } }),
    ];
  }
  if (caseName === "takeover") {
    const earlyLookup = (trace: Array<Record<string, any>>) => {
      const i = trace.findIndex((ev) => ev.event === "lookup");
      [trace[i - 1], trace[i]] = [trace[i], trace[i - 1]];
      [trace[i - 1].ns, trace[i].ns] = [trace[i].ns, trace[i - 1].ns];
    };
    const lostRenewal = (rows: Record<string, Record<string, Array<Record<string, any>>>>) => {
      for (const name of ["last lease", "lease clock moved backwards", "activity lease expired"]) {
        rows[name].intents[0].updated_at_ns = 100;
      }
    };
    const lostPrefix = (rows: Record<string, Record<string, Array<Record<string, any>>>>) => {
      for (const name of ["ambiguous settlement", "blocked resend"]) {
        rows[name].audit_log[0].detail = "changed";
      }
    };
    return [
      corrupt("overlapping operation", { edit: earlyLookup }),
      corrupt("boundary order", {
        edit: (t) => {
          const idx = t.findIndex((e) => e.event === "blocked resend");
          t.splice(idx, 1);
        },
      }),
      corrupt("lease witness", { change: lostRenewal }),
      corrupt("resend changed settlement", { change: (r) => { r["blocked resend"].intents = []; } }),
      corrupt("lookup timeline", { substitute: [`FOUND ${CHARGE} 2 42`, `FOUND ${CHARGE} 2 99`] }),
      corrupt("overwritten winner", { change: (r) => { r["stale decision refused"].workflows[0].state_json = "99"; } }),
      corrupt("lease clock moved backwards", { change: (r) => { r["lease clock moved backwards"].intents[0].updated_at_ns = 109; } }),
      corrupt("activity lease expired", { change: (r) => { r["activity lease expired"].intents[0].status = "Succeeded"; } }),
      corrupt("stable key", { change: (r) => { r["ambiguous settlement"].intents[0].idempotency_key = "other"; } }),
      corrupt("receipt", { change: (r) => { r["ambiguous settlement"].intents[0].output_json = "99"; } }),
      corrupt("audit", { change: (r) => { r.winner.audit_log.pop(); } }),
      corrupt("lost audit prefix", { change: lostPrefix }),
    ];
  }
  const reverseReview = (rows: Record<string, Record<string, Array<Record<string, any>>>>) => {
    for (const name of ["reviewed", "no resend"]) {
      const auditRow = rows[name].audit_log[3];
      auditRow.detail = String(auditRow.detail).replace("confirmed_succeeded", "confirmed_not_executed");
    }
  };
  const checks = [corrupt("review decision", { change: reverseReview })];
  if (caseName === "receipt") {
    checks.push(corrupt("send timeline", { substitute: ["INVALID intent is not in flight", "COMMIT"] }));
  }
  return [
    ...checks,
    corrupt("premature retry", { change: (r) => { r["no automatic retry"].intents[0].status = "Pending"; } }),
    corrupt("requests", { change: (_, l) => { l.requests.push(l.requests[0]); } }),
    corrupt("captures", { change: (_, l) => { l.captures.push(l.captures[0]); } }),
    corrupt("replies", { change: (_, l) => { l.replies.push([42]); } }),
  ];
}

export async function runCases(
  binary: string,
  folder: string | null,
  database?: (caseName: FailoverCase) => string,
): Promise<void> {
  const store = database ? "pg" : "sqlite";
  for (const caseName of CASES) {
    const events = await exercise(binary, caseName, database ? database(caseName) : null);
    if (folder) {
      writeFileSync(join(folder, `${store}-${caseName}.json`), JSON.stringify(events, null, 2), {
        flag: "wx",
      });
    }
    const report = verify(caseName, events);
    const faults = challenge(caseName, events);
    console.log(JSON.stringify({ store, case: caseName, ...report, rejected: faults }));
  }
}

function sqliteVersion(): string {
  const db = new Database(":memory:");
  try {
    return String((db.query("SELECT sqlite_version() AS v").get() as { v: string }).v);
  } finally {
    db.close();
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let dockerSocket: string | null = null;
  let colima = false;
  let replay: string | null = null;
  let evidence: string | null = null;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--docker-socket") {
      dockerSocket = args[++i] ?? null;
      if (!dockerSocket) {
        console.error("error: --docker-socket requires a path");
        process.exit(2);
      }
    } else if (arg === "--colima") {
      colima = true;
    } else if (arg === "--replay") {
      replay = args[++i] ?? null;
      if (!replay) {
        console.error("error: --replay requires a directory");
        process.exit(2);
      }
    } else if (arg === "--evidence") {
      evidence = args[++i] ?? null;
      if (!evidence) {
        console.error("error: --evidence requires a directory");
        process.exit(2);
      }
    } else if (arg === "-h" || arg === "--help") {
      console.log(
        "usage: failover.ts [--docker-socket PATH | --colima | --replay DIR] [--evidence DIR]",
      );
      return;
    } else {
      console.error(`error: unrecognized argument: ${arg}`);
      process.exit(2);
    }
  }

  const exclusive = [dockerSocket !== null, colima, replay !== null].filter(Boolean).length;
  if (exclusive > 1) {
    console.error("error: --docker-socket, --colima, and --replay are mutually exclusive");
    process.exit(2);
  }
  if (replay) {
    if (evidence) {
      console.error("error: replay cannot create evidence");
      process.exit(2);
    }
    const inventory = parseJsonStrict(readFileSync(join(replay, "local.json"), "utf8")) as Record<
      string,
      any
    >;
    assertEq(
      deepEqual(inventory.stores, ["sqlite"]) || deepEqual(inventory.stores, ["sqlite", "pg"]),
      "invalid stores inventory",
    );
    for (const store of inventory.stores as string[]) {
      for (const caseName of CASES) {
        const events = parseJsonStrict(
          readFileSync(join(replay, `${store}-${caseName}.json`), "utf8"),
        ) as Array<Record<string, any>>;
        assertEq(
          events[0].store === store && events[0].binary === inventory.binary,
          "store or binary mismatch",
        );
        console.log(store, caseName, verify(caseName, events), challenge(caseName, events).length);
      }
    }
    return;
  }

  if (evidence) {
    mkdirSync(evidence);
  }
  const root = mkdtempSync(join(tmpdir(), "fl37-build-"));
  try {
    const binary = build(root);
    if (evidence) {
      const stores = colima || dockerSocket ? ["sqlite", "pg"] : ["sqlite"];
      writeFileSync(
        join(evidence, "local.json"),
        JSON.stringify({ stores, binary: sha256Hex(readFileSync(binary)) }),
      );
    }
    console.log("sqlite observer", sqliteVersion());
    await runCases(binary, evidence);
    if (colima || dockerSocket) {
      const sock = dockerSocket ?? join(homedir(), ".colima/default/docker.sock");
      await withPostgresDocker(sock, colima, async (database) => {
        await runCases(binary, evidence, database);
      });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  await main();
}
