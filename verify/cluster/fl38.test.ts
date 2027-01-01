/** FL-38 local rehearsal and offline inventory verification.
 * Runs all fl38-inventory negative controls offline via `bun test verify/cluster/fl38.test.ts`.
 * Set `FL38_BUILDS=/path/to/builds` (containing old-demo, new-demo, v1-demo, v2-demo)
 * to also run the live mixed-release binary tests.
 */
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  COMPLETE,
  completed,
  copyDb,
  dbSnapshot,
  httpRequest,
  PARKED,
  refuseOpen,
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
import { runOverlap } from "./fl38/cases.ts";
import {
  BUILDS,
  CLEAR,
  HANDLER,
  HELD,
  legacyCopy,
  PEER,
  QUEUED,
  seedOfflineV2CompletedOrder,
} from "./fl38/fixtures.ts";

export { legacyCopy };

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

  test.skipIf(!BUILDS)("test_graceful", async () => {
    await runOverlap({ builds: BUILDS!, root, db, refuse }, false);
  }, 60_000);

  test.skipIf(!BUILDS)("test_kill", async () => {
    await runOverlap({ builds: BUILDS!, root, db, refuse }, true);
  }, 60_000);
});
