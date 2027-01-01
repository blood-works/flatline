/** C025/C042. Cut a store writer inside its transaction and across COMMIT. */
import assert from "node:assert";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parseJsonStrict } from "../verdicts/history-verdict.ts";
import { BufferedProcess, deepEqual } from "../upgrades/test-journal-upgrade.ts";
import { commit, type TrialLike, type UnpackFn } from "./fault_operations.ts";
import { marker, release, withPrepared } from "./fault_race.ts";

type WriterFn<T> = (child: BufferedProcess) => Promise<T> | T;
type ConditionFn = () => boolean;

async function withWriter<T>(trial: TrialLike, binary: string, fn: WriterFn<T>): Promise<T> {
  const env: Record<string, string> = { ...trial.env, FAULT_STEP: "order-pay" };
  const child = new BufferedProcess([binary], {
    env,
    cwd: trial.folder,
    stdin: "pipe",
  });
  let result: T;
  try {
    result = await fn(child);
  } finally {
    await child.killAndWait(10_000);
  }
  assert(child.signalCode === "SIGKILL");
  return result;
}

async function await_condition(child: BufferedProcess, predicate: ConditionFn): Promise<void> {
  const deadline = performance.now() + 20_000;
  while (!predicate()) {
    assert(child.isAlive() && performance.now() < deadline, "missed commit checkpoint");
    assert(!(await child.hasUnreadOutput(10)), "early reply");
  }
}

export async function lose_pg_reply(trial: TrialLike): Promise<void> {
  // A deferred constraint trigger runs only once the worker has sent COMMIT.
  // Hold that trigger in this isolated database, stop the writer process, and
  // let another connection observe the commit before killing the stopped client.
  assert(trial.url !== null);
  const url = new URL(trial.url);
  assert(url.hostname === "127.0.0.1" && url.pathname.startsWith("/flatline_upgrade_"));
  trial.psql(`CREATE FUNCTION wait_commit() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN PERFORM pg_advisory_xact_lock(9321,42); RETURN NEW; END $$;
        CREATE CONSTRAINT TRIGGER before_reply AFTER INSERT ON intents
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wait_commit();`);
  const args = [
    "psql",
    "-X",
    "-qAtw",
    "-v",
    "ON_ERROR_STOP=1",
    "-h",
    "127.0.0.1",
    "-p",
    String(url.port),
    "-U",
    "postgres",
    "-d",
    url.pathname.slice(1),
  ];
  const env: Record<string, string> = {
    ...trial.env,
    PGPASSWORD: process.env.PGPASSWORD ?? "",
    PGSSLMODE: "disable",
  };
  const lock = new BufferedProcess(args, { env, stdin: "pipe" });
  try {
    await lock.writeStdin("SELECT 'held' FROM pg_advisory_lock(9321,42);\n");
    assert((await lock.readLine(10_000)).trim() === "held");
    await withWriter(trial, trial.binary, async (child) => {
      await await_condition(
        child,
        () =>
          trial.psql(
            `SELECT count(*) FROM pg_locks
             WHERE locktype='advisory' AND classid=9321 AND objid=42 AND NOT granted
             AND database=(SELECT oid FROM pg_database WHERE datname=current_database())`,
          ) === "1",
      );
      assert(trial.psql("SELECT count(*) FROM intents") === "0");
      child.stopAndWait();
      lock.closeStdin();
      assert((await lock.waitExit(10_000)) === 0);
      await await_condition(child, () => trial.psql("SELECT count(*) FROM intents") === "3");
      assert(!(await child.hasUnreadOutput(0)));
    });
  } finally {
    lock.closeStdin();
    await lock.waitExit(10_000).catch(() => lock.killAndWait(5_000));
  }
}

export async function interrupted_payment(
  trial: TrialLike,
  unpack: UnpackFn,
  caseName: string,
  cut_writer: string,
): Promise<void> {
  await commit(trial, "order-new");
  assert((await trial.kill("order-refresh")) === "accepted 1 []");
  const original = await trial.reopen_twice("before payment");
  const keys = ["5:batch/2/0/4:exit", "5:batch/2/1/4:book", "5:batch/2/2/5:enter"];

  function accepted(reply: string): void {
    const jsonPart = reply.split(" ").slice(2).join(" ");
    assert(reply.startsWith("accepted 2 ") && deepEqual(parseJsonStrict(jsonPart), keys), reply);
  }

  if (caseName === "lost") {
    if (trial.url) {
      await lose_pg_reply(trial);
    } else {
      // SQLite has no network reply. Hide the adapter return from its caller.
      await trial.hold("order-pay", (result) => {
        accepted(result);
      });
    }
  } else {
    // The cut copy pauses after all three command inserts. The second
    // worker has already opened its store before the write lock is held.
    await withPrepared(trial, "race-order-pay", {}, async (rival) => {
      await withWriter(trial, cut_writer, async (child) => {
        const checkpoint = join(trial.folder, "saving.order");
        await await_condition(
          child,
          () => existsSync(checkpoint) && readFileSync(checkpoint, "utf8") === "inserted",
        );
        assert(deepEqual(trial.state(), original));
        if (caseName === "race") {
          await release(rival, "SENDING");
          assert(!(await rival.hasUnreadOutput(50)));
        }
      });
      if (caseName === "race") {
        accepted(await marker(rival));
      } else {
        assert(deepEqual(await trial.reopen_twice("aborted"), original));
        await release(rival, "SENDING");
        accepted(await marker(rival));
      }
    });
  }

  const paid = await trial.reopen_twice("one committed payment");
  const wfs = unpack(paid.workflows);
  assert(wfs.length === 1);
  const env = wfs[0];
  assert(env.revision === 2 && paid.signals.length === 0 && paid.timers.length === 0);
  assert(paid.audit_log.length === original.audit_log.length + 1);
  const decisions = unpack(paid.audit_log).filter((a) => a.revision === 2);
  assert(decisions.length === 1);
  assert(decisions[0].kind === "TransitionAccepted");
  const items = unpack(paid.intents).sort((a, b) => Number(a.cmd_index) - Number(b.cmd_index));
  assert(deepEqual(items.map((i) => i.idempotency_key), keys));
  assert(deepEqual(items.map((i) => i.payload_json), ["0", "10", "1"]));
  assert(items.every((i) => i.status === "Pending" && i.attempt === 0));
  assert((await trial.kill("order-pay")) === "ignored-already paid 2 []");
  const again = await trial.reopen_twice("retry after loss");
  assert(deepEqual(again.intents, paid.intents) && deepEqual(again.workflows, paid.workflows));
  assert(again.audit_log.length === paid.audit_log.length + 1);
}
