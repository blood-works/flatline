/** Three-way decision fixture using real subprocesses and the independent Gateway. */
import { Database } from "bun:sqlite";
import assert from "node:assert";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { canonical, parseJsonStrict, toBigInt } from "../verdicts/history-verdict.ts";
import {
  type AnyRow,
  BufferedProcess,
  deepEqual,
  normalizeTuple,
  sleep,
  timeNs,
} from "../upgrades/test-journal-upgrade.ts";
import { expire } from "./fault_boundaries.ts";
import {
  commit,
  Gateway,
  type StateRows,
  type TrialLike,
  type UnpackFn,
} from "./fault_operations.ts";

export type PreparedFn<T> = (child: BufferedProcess) => Promise<T> | T;
export type RaceCaseFn = (
  trial: TrialLike,
  unpack: UnpackFn,
  arg: any,
) => Promise<void>;

export async function marker(child: BufferedProcess): Promise<string> {
  const value = (await child.readLine(30_000)).trim();
  assert(Boolean(value) && child.isAlive(), value);
  return value;
}

export async function withPrepared<T>(
  trial: TrialLike,
  step: string,
  extra: Record<string, string>,
  fn: PreparedFn<T>,
): Promise<T> {
  /** Hold a real worker after the snapshot read and immediately before commit. */
  const env: Record<string, string> = { ...trial.env, FAULT_STEP: step, ...extra };
  const child = new BufferedProcess([trial.binary], {
    env,
    cwd: trial.folder,
    stdin: "pipe",
  });
  let result: T;
  try {
    assert((await marker(child)) === "READY");
    result = await fn(child);
  } finally {
    await child.killAndWait(10_000);
  }
  assert(child.signalCode === "SIGKILL", String(child.signalCode));
  return result;
}

export async function release(child: BufferedProcess, expected: string): Promise<void> {
  await child.writeStdin("1");
  const result = await marker(child);
  assert(result === expected, `${result} !== ${expected}`);
}

export function capture(gateway: Gateway, external: AnyRow): void {
  // The bank owns the external operation. The workflow receives a payment
  // notice, which on its own does not establish that capture took place.
  assert(gateway.reserve("batch/1", external) === "send");
  assert(gateway.capture(external, 11) === 42);
  assert(deepEqual(gateway.inspect("captures"), [["shop", "order-1", 11, 12, 42]]));
}

export async function three_way(
  trial: TrialLike,
  unpack: UnpackFn,
  order: readonly [string, string, string],
): Promise<void> {
  // Equal timestamps do not imply priority. All events for wait 1 are eligible.
  // The first successful compare-and-swap wins. Vary ingress and delivery separately.
  const [winner, second, third] = order;
  const gateway = new Gateway(trial.folder);
  const external = {
    idempotency_key: "bank-1",
    attempt: 1,
    payload_json: JSON.stringify({ scope: "shop", operation: "order-1", amount: 12 }),
  };
  await commit(trial, "create");
  await withPrepared(trial, "race-enter", {}, async (entering) => {
    await commit(trial, `race-${second}`);
    await release(entering, "COMMIT");
  });
  await commit(trial, `race-${third}`);
  const initial = await commit(trial, `race-${winner}`);
  const initialSignals = unpack(initial.signals);
  assert(initialSignals.length === 3);
  for (const sig of initialSignals) {
    if (String(sig.signal_id).startsWith("timer:") && trial.url) {
      assert(toBigInt(sig.created_at_ns) >= 100n, `timer signal clock regressed: ${sig.created_at_ns}`);
    } else {
      assert(toBigInt(sig.created_at_ns) === 100n, `unexpected signal created_at_ns: ${sig.created_at_ns}`);
    }
  }
  assert((await trial.kill("race-payment")) === "DUPLICATE");
  assert((await trial.kill("race-cancel")) === "DUPLICATE");
  if (winner === "payment") {
    capture(gateway, external);
  }

  // Stop one worker before it can write any part of its decision.
  trial.env.RACE_WORKER = "abandoned";
  trial.env.RACE_SHORT = "yes";
  const claimed = await commit(trial, "race-claim");
  const abandonedList = unpack(claimed.signals).filter((s) => s.status === "InFlight");
  assert(abandonedList.length === 1);
  const abandoned = abandonedList[0];
  await withPrepared(trial, "race-decide", { RACE_SIGNAL: canonical(abandoned) }, async () => {});
  assert(deepEqual(await trial.reopen_twice("before-decision"), claimed));
  await expire(abandoned);
  delete trial.env.RACE_SHORT;
  for (let i = 0; i < 3; i++) {
    trial.env.RACE_WORKER = `replacement-${i}`;
    assert((await trial.kill("race-claim")) === "COMMIT");
  }
  const leased = await trial.reopen_twice("replacement");
  const inputs: Record<string, AnyRow> = {};
  for (const s of unpack(leased.signals)) {
    inputs[String(s.signal_name)] = s;
  }
  assert(
    Object.keys(inputs).length === 3 &&
      Object.values(inputs).every((s) => s.status === "InFlight"),
  );
  assert(inputs[String(abandoned.signal_name)].claim_generation === 2);
  await withPrepared(
    trial,
    "race-decide",
    { RACE_SIGNAL: canonical(abandoned) },
    async (stale) => {
      await release(stale, "INVALID stale signal claim");
    },
  );
  assert(deepEqual(await trial.reopen_twice("stale"), leased));

  // Both workers have read revision 1. Kill the first just after the commit,
  // without letting the client see its response. Deliver the rival next.
  let durable: StateRows = {};
  await withPrepared(
    trial,
    "race-decide",
    { RACE_SIGNAL: canonical(inputs[second]) },
    async (rival) => {
      await withPrepared(
        trial,
        "race-decide",
        { RACE_SIGNAL: canonical(inputs[winner]) },
        async (accepted) => {
          await release(accepted, "COMMIT");
        },
      );
      durable = await trial.reopen_twice("decision");
      await release(rival, "LOST");
    },
  );
  assert(deepEqual(await trial.reopen_twice("lost"), durable));
  const envs = unpack(durable.workflows);
  const intents = unpack(durable.intents);
  assert(envs.length === 1 && intents.length === 1);
  const env = envs[0];
  const intent = intents[0];
  const state = {
    run: "batch",
    occurrence: 1,
    winner,
    signal_id: inputs[winner].signal_id,
  };
  assert(env.revision === 2 && deepEqual(parseJsonStrict(String(env.state_json)), state));
  assert(intent.activity_name === (winner === "payment" ? "fulfill" : "stop"));
  assert(
    intent.workflow_revision === 2 &&
      deepEqual(parseJsonStrict(String(intent.payload_json)), state),
  );
  const choices = unpack(durable.audit_log).filter((a) => a.revision === 2);
  assert(choices.length === 1);
  const choice = choices[0];
  assert(choice.event_name === winner && deepEqual(parseJsonStrict(String(choice.detail)), state));
  assert(
    deepEqual(
      durable.signals.filter((s) => s.status === "Processed").map((s) => s.signal_name),
      [winner],
    ),
  );

  // A delayed payment becomes real after a cancellation or timeout has won.
  if (winner !== "payment") {
    assert(gateway.inspect("captures").length === 0);
    capture(gateway, external);
  }
  const waiting = await commit(trial, "race-next-wait");
  assert(waiting.workflows[0].status_tag === "waiting-release-2");
  let disposed: StateRows = {};
  for (const loser of [third, second]) {
    trial.env.RACE_SIGNAL = canonical(inputs[loser]);
    assert((await trial.kill("race-decide")) === "INELIGIBLE");
    const before = trial.state();
    assert((await trial.kill("race-next-wake")) === "WRONG-WAIT");
    assert(deepEqual(await trial.reopen_twice("old-wake"), before));
    disposed = await commit(trial, "race-dispose");
    assert(deepEqual(disposed.workflows, waiting.workflows));
    assert(deepEqual(disposed.intents, durable.intents));
  }
  const losers = unpack(disposed.audit_log)
    .filter((a) => a.kind === "TransitionIgnored")
    .sort((a, b) => Number(a.seq) - Number(b.seq));
  assert(deepEqual(losers.map((a) => a.event_name), [third, second]));
  if (winner !== "payment") {
    assert(losers.some((a) => a.detail === "review-required:shop/order-1/42"));
  }

  // A genuine wake for the new occurrence must still progress after old inputs.
  await commit(trial, "race-next-send");
  const current = await commit(trial, "race-claim");
  const wakes = unpack(current.signals).filter((s) => s.status === "InFlight");
  assert(wakes.length === 1);
  const wake = wakes[0];
  assert(wake.signal_id === "wait-2-release");
  trial.env.RACE_SIGNAL = canonical(wake);
  const released = await commit(trial, "race-next-wake");
  assert(released.workflows[0].status_tag === "released-2");
  assert(deepEqual(parseJsonStrict(String(released.workflows[0].state_json)), state));
  assert(deepEqual(released.intents, durable.intents));
  assert(released.signals.every((s) => s.status === "Processed"));

  // A second external ledger records publication of the chosen branch. The
  // worker disappears after the effect and before the intent can settle.
  trial.env.FAULT_KEY = String(intent.idempotency_key);
  trial.env.FAULT_SHORT = "yes";
  const path = join(trial.folder, "published.db");
  let active: AnyRow = {};
  await trial.hold("reserve", (result) => {
    assert(result === "COMMIT");
    const activeList = unpack(trial.state().intents);
    assert(activeList.length === 1);
    active = activeList[0];
    assert(active.status === "InFlight" && active.attempt === 1);
    const db = new Database(path, { safeIntegers: true });
    try {
      db.exec("CREATE TABLE published(command TEXT PRIMARY KEY, branch TEXT)");
      db.query("INSERT INTO published VALUES (?,?)").run(String(active.idempotency_key), winner);
    } finally {
      db.close();
    }
  });
  assert(deepEqual((await trial.reopen_twice("after-publication")).workflows, released.workflows));
  await expire(active);
  const parked = await commit(trial, "recover");
  assert(deepEqual(parked.intents.map((row) => row.status), ["UnknownOutcome"]));
  assert((await trial.kill("reserve")) === "NOT-CLAIMABLE");
  const pubDb = new Database(path, { safeIntegers: true });
  try {
    assert(
      deepEqual(
        pubDb.query("SELECT * FROM published").values().map(normalizeTuple),
        [[intent.idempotency_key, winner]],
      ),
    );
  } finally {
    pubDb.close();
  }
  trial.env.FAULT_OUTPUT = "1";
  trial.env.FAULT_REFERENCE = "published/1";
  const reviewed = await commit(trial, "review");
  for (let i = 0; i < 2; i++) {
    const claimedNotice = await commit(trial, "race-claim");
    const notices = unpack(claimedNotice.signals).filter((s) => s.status === "InFlight");
    assert(notices.length === 1);
    trial.env.FAULT_APPROVAL = canonical(notices[0]);
    await commit(trial, "ack");
  }
  assert((await trial.kill("race-close")) === "REVIEW");
  trial.env.RACE_EVIDENCE = JSON.stringify({
    actor: "reviewer",
    receipt: "shop/order-1/42",
    result: winner === "payment" ? "confirmed" : "refund-required",
  });
  const final = await commit(trial, "race-close");
  const closedList = unpack(final.workflows);
  assert(closedList.length === 1);
  const closed = closedList[0];
  assert(deepEqual(parseJsonStrict(String(closed.state_json)), state) && closed.revision === 5);
  assert(closed.closure === (winner === "payment" ? "Completed" : "Cancelled"));
  assert(final.signals.every((s) => s.status === "Processed"));
  assert(deepEqual(final.intents, reviewed.intents));
  const decisions = unpack(final.audit_log).filter((a) => a.revision === 5);
  assert(decisions.length === 1);
  assert(decisions[0].detail === trial.env.RACE_EVIDENCE);
  assert(gateway.reserve("batch/1", external) === "park");
  assert(deepEqual(gateway.inspect("requests"), [["shop", "order-1", 11]]));
  assert(deepEqual(gateway.inspect("captures"), [["shop", "order-1", 11, 12, 42]]));
  assert(deepEqual(gateway.inspect("replies"), [[42]]));
}

export function race_cases(): Array<readonly [RaceCaseFn, any]> {
  const out: Array<readonly [RaceCaseFn, any]> = [];
  for (const worker of ["settled", "stopped"] as const) {
    out.push([active_wake, worker]);
  }
  const orders: Array<readonly [string, string, string]> = [
    ["payment", "cancel", "timeout"],
    ["payment", "timeout", "cancel"],
    ["cancel", "payment", "timeout"],
    ["cancel", "timeout", "payment"],
    ["timeout", "payment", "cancel"],
    ["timeout", "cancel", "payment"],
  ];
  for (const order of orders) {
    out.push([three_way, order]);
  }
  return out;
}

// C004 / C006. Repeat the independent active_wake.ts schedules in the release gate.
export async function active_wake(
  trial: TrialLike,
  unpack: UnpackFn,
  worker: string,
): Promise<void> {
  const stop = worker === "stopped";
  await commit(trial, "create");
  await withPrepared(trial, "race-enter", {}, async (entering) => {
    await release(entering, "COMMIT");
  });
  await commit(trial, "race-payment");
  await commit(trial, "race-timeout");
  await commit(trial, "race-claim");
  const claims = await commit(trial, "race-claim");
  const events: Record<string, AnyRow> = {};
  for (const r of unpack(claims.signals)) events[String(r.signal_name)] = r;
  assert(deepEqual(Object.keys(events).sort(), ["payment", "timeout"]));
  assert(Object.values(events).every((s) => s.status === "InFlight"));
  await withPrepared(
    trial,
    "race-decide",
    { RACE_SIGNAL: canonical(events.payment) },
    async (deciding) => {
      await release(deciding, "COMMIT");
    },
  );
  const winner = await trial.reopen_twice("winner");
  const wfs = unpack(winner.workflows);
  const cmds = unpack(winner.intents);
  assert(wfs.length === 1 && cmds.length === 1);
  const wf = wfs[0];
  const command = cmds[0];
  assert(wf.revision === 2 && (parseJsonStrict(String(wf.state_json)) as AnyRow).winner === "payment");
  assert(command.activity_name === "fulfill" && command.status === "Pending");
  const key = String(command.idempotency_key);
  trial.env.FAULT_KEY = key;
  trial.env.RACE_SIGNAL = canonical(events.timeout);
  if (stop) trial.env.FAULT_SHORT = "yes";

  let active: AnyRow = {};
  let after: StateRows = {};
  await trial.hold("reserve", async (result) => {
    assert(result === "COMMIT");
    const before = trial.state();
    const actives = unpack(before.intents);
    assert(actives.length === 1);
    active = actives[0];
    assert(active.status === "InFlight" && active.attempt === 1);
    assert((await trial.kill("race-payment")) === "DUPLICATE");
    assert(deepEqual(trial.state(), before));
    assert((await trial.kill("race-decide")) === "INELIGIBLE");
    assert(deepEqual(trial.state(), before));
    assert((await trial.kill("race-dispose")) === "COMMIT");
    after = trial.state();
    assert(timeNs() < toBigInt(active.lease_expires_at_ns), "delivery missed the active lease");
    assert(deepEqual(after.workflows, winner.workflows) && deepEqual(after.intents, before.intents));
    assert(deepEqual(after.timers, before.timers));
    assert(after.signals.length === 2 && after.signals.every((s) => s.status === "Processed"));
    const oldLog = unpack(before.audit_log).sort((a, b) => Number(a.seq) - Number(b.seq));
    const newLog = unpack(after.audit_log).sort((a, b) => Number(a.seq) - Number(b.seq));
    assert(
      deepEqual(newLog.slice(0, -1), oldLog) &&
        newLog[newLog.length - 1].kind === "TransitionIgnored",
    );
    assert(newLog[newLog.length - 1].event_name === "timeout");
    assert(newLog[newLog.length - 1].detail === `superseded:${events.timeout.signal_id}`);
    if (!stop) {
      assert((await trial.kill("receipt")) === "COMMIT");
    }
  });
  if (stop) {
    assert(deepEqual(await trial.reopen_twice("lost worker"), after));
    await expire(active);
  }
  const final = await commit(trial, "recover");
  const finalIntents = unpack(final.intents);
  assert(finalIntents.length === 1);
  const intent = finalIntents[0];
  assert(intent.attempt === 1 && intent.idempotency_key === key);
  assert(intent.status === (stop ? "UnknownOutcome" : "Succeeded"));
  assert(deepEqual(final.workflows, winner.workflows));
  assert((await trial.kill("reserve")) === "NOT-CLAIMABLE");
  assert(deepEqual(await commit(trial, "recover"), final));
  const notices = final.signals.filter((s) => s.status === "Pending");
  assert(notices.length === 1);
  const notice = notices[0];
  assert(notice.signal_name === (stop ? "activity.unknown_outcome" : "activity.succeeded"));
  assert((parseJsonStrict(String(notice.payload_json)) as AnyRow).idempotency_key === key);
}

export function install_wait_cut(sourcePath: string): void {
  /** Pause only a disposable writer after snapshot UPDATE and before audit INSERT. */
  const storeDir = dirname(sourcePath);
  const workflowPath = join(storeDir, "tx/workflow.blood");
  let body = readFileSync(workflowPath, "utf8");
  const anchor = "    push_audit_tx(mut tx, wf_id, req.audit)?";
  const txPos = body.indexOf("priv fn commit_transition_tx(");
  const updatePos = body.indexOf("UPDATE workflows SET", txPos);
  const anchorPos = body.indexOf(anchor);
  assert(body.split(anchor).length - 1 === 1 && updatePos !== -1 && updatePos < anchorPos);
  if (basename(storeDir) === "pg") {
    // The fixture's main already provides Fs. Thread it only through the
    // disposable writer, without adding capabilities to the real layer.
    for (const symbol of ["priv fn start_workflow_tx(", "priv fn commit_transition_tx("]) {
      const symPos = body.indexOf(symbol);
      const at = body.indexOf("needs {", symPos) + "needs {".length;
      body = `${body.slice(0, at)} std.sys.Fs,${body.slice(at)}`;
    }
    const layerPath = join(storeDir, "layer.blood");
    const layerBody = readFileSync(layerPath, "utf8");
    const symPos = layerBody.indexOf("pub layer Store.Postgres(");
    const at = layerBody.indexOf("needs {", symPos) + "needs {".length;
    writeFileSync(layerPath, `${layerBody.slice(0, at)} std.sys.Fs,${layerBody.slice(at)}`);
  }
  const pause = `
    if req.intents.len() == 3 {
        std.sys.write_text("saving.order", "inserted") catch {
            _ => fail flatline.workflow.StoreError.Backend { detail: "order marker failed" }
        }
        std.sys.Clock.sleep(std.time.seconds(60))
        fail flatline.workflow.StoreError.Backend { detail: "supervisor missed order cut" }
    }
    if req.audit.event_name == "cut_wait" {
        std.sys.write_text("saving.wait", "updated") catch {
            _ => fail flatline.workflow.StoreError.Backend { detail: "wait marker failed" }
        }
        std.sys.Clock.sleep(std.time.seconds(60))
        fail flatline.workflow.StoreError.Backend { detail: "supervisor missed wait cut" }
    }
`;
  writeFileSync(workflowPath, body.replace(anchor, pause + anchor));
}

export async function interrupt_save(
  trial: TrialLike,
  cut_writer: string,
  sender: BufferedProcess | null = null,
): Promise<void> {
  // An externally observable marker is written strictly inside the transaction.
  // A return from commit (including an error) does not count as a crash.
  const writer = trial.clone();
  writer.binary = cut_writer;
  await withPrepared(writer, "race-enter-cut", {}, async (child) => {
    await child.writeStdin("1");
    const markerPath = join(trial.folder, "saving.wait");
    const deadline = performance.now() + 20_000;
    while (!existsSync(markerPath) || readFileSync(markerPath, "utf8") !== "updated") {
      assert(performance.now() < deadline && child.isAlive(), "no in-transaction wait marker");
      assert(!(await child.hasUnreadOutput(10)), "writer returned before wait cut");
    }
    if (sender) {
      await release(sender, "SENDING");
    }
    assert(child.isAlive() && !(await child.hasUnreadOutput(0)));
  });
}

export async function wait_registration(
  trial: TrialLike,
  unpack: UnpackFn,
  caseName: string,
  cut_writer: string,
): Promise<void> {
  /** C005 / C007. One cancellation is itself sufficient to finish this wait. */
  const original = await commit(trial, "create");
  if (caseName === "before" || caseName === "cut-pending") {
    const pending = await commit(trial, "race-cancel");
    if (caseName === "cut-pending") {
      await interrupt_save(trial, cut_writer);
      assert(deepEqual(await trial.reopen_twice("cut with accepted cancellation"), pending));
    }
  }
  if (caseName === "cut-arrival") {
    // Open the sender before the writer takes the lock. Release its send
    // inside the unfinished save and kill the writer before awaiting commit.
    await withPrepared(trial, "race-send-cancel", {}, async (sender) => {
      await interrupt_save(trial, cut_writer, sender);
      assert((await marker(sender)) === "COMMIT");
    });
    const recovered = await trial.reopen_twice("cut with concurrent cancellation");
    assert(deepEqual({ ...recovered, signals: [] }, original));
  }
  await withPrepared(trial, "race-enter", {}, async (entering) => {
    if (caseName === "during") {
      await commit(trial, "race-cancel");
    }
    await release(entering, "COMMIT");
  });
  if (caseName === "after") {
    await commit(trial, "race-cancel");
  }
  const waiting = await trial.reopen_twice("replacement");
  const waitingWfs = unpack(waiting.workflows);
  const waitingSigs = unpack(waiting.signals);
  assert(waitingWfs.length === 1 && waitingSigs.length === 1);
  const waitingEnv = waitingWfs[0];
  const wake = waitingSigs[0];
  assert(
    waitingEnv.revision === 1 &&
      deepEqual(parseJsonStrict(String(waitingEnv.state_json)), { wait: 1 }),
  );
  assert(wake.status === "Pending" && wake.signal_id === "wait-1-cancel");
  assert((await trial.kill("race-cancel")) === "DUPLICATE");
  assert(deepEqual(trial.state(), waiting));
  trial.env.RACE_WORKER = "replacement";
  const claimSigs = unpack((await commit(trial, "race-claim")).signals);
  assert(claimSigs.length === 1);
  const claim = claimSigs[0];
  assert(claim.lease_owner === "replacement" && claim.claim_generation === 1);
  trial.env.RACE_SIGNAL = canonical(claim);
  const closed = await commit(trial, "race-end-cancel");
  const closedWfs = unpack(closed.workflows);
  const closedSigs = unpack(closed.signals);
  assert(closedWfs.length === 1 && closedSigs.length === 1);
  const closedEnv = closedWfs[0];
  const done = closedSigs[0];
  assert(closedEnv.revision === 2 && closedEnv.closure === "Cancelled");
  assert(done.status === "Processed" && done.processed_by === "replacement");
  assert(closed.intents.length === 0 && closed.timers.length === 0);
  const history = unpack(closed.audit_log).sort((a, b) => Number(a.seq) - Number(b.seq));
  assert(
    deepEqual(
      history.map((a) => [a.revision, a.event_name]),
      [
        [0, ""],
        [1, "enter_wait"],
        [2, "cancel"],
      ],
    ),
  );
  const expectedState = {
    run: "batch",
    occurrence: 1,
    winner: "cancel",
    signal_id: "wait-1-cancel",
  };
  assert(
    deepEqual(parseJsonStrict(String(history[history.length - 1].detail)), expectedState) &&
      deepEqual(parseJsonStrict(String(closedEnv.state_json)), expectedState),
  );
  assert((await trial.kill("race-cancel")) === "DUPLICATE");
  assert((await trial.kill("race-claim")) === "EMPTY");
  assert(deepEqual(await trial.reopen_twice("duplicate after cancellation"), closed));
}
