/** U08. A cancelled v1 submission cannot replace an earlier, unreported charge. */
import assert from "node:assert";

import { parseJsonStrict } from "../verdicts/history-verdict.ts";
import { type AnyRow, deepEqual } from "../upgrades/test-journal-upgrade.ts";
import {
  commit,
  Gateway,
  restore,
  snapshot,
  type StateRows,
  type TrialLike,
  type UnpackFn,
} from "./fault_operations.ts";

export async function submission(
  source: TrialLike,
  branch: TrialLike,
  unpack: UnpackFn,
  legacy: string,
  key: string,
  cancel: boolean,
): Promise<Record<string, unknown>> {
  const candidate = source.binary;
  source.binary = legacy;
  branch.binary = legacy;
  const initial = await commit(source, "create");
  const backup = snapshot(source);
  assert(initial.intents.length === 0 && initial.workflows[0].dedupe_key === "order-1");
  let claimed: StateRows = {};
  for (const step of ["schedule", "send", "claim"]) {
    claimed = await commit(source, step);
  }
  source.remember_approval(claimed, "approval");
  await commit(source, "advance");
  const gateway = new Gateway(source.folder);
  let active: StateRows = {};
  let external: AnyRow = {};
  await source.hold("take-charge", (response) => {
    assert(response === "COMMIT");
    active = source.state();
    const matched = unpack(active.intents).filter((i) => i.idempotency_key === key);
    assert(matched.length === 1);
    const first = matched[0];
    assert(first.attempt === 1 && first.status === "InFlight");
    external = {
      ...first,
      payload_json: JSON.stringify({
        scope: "shop",
        operation: "order-1",
        amount: (parseJsonStrict(String(first.payload_json)) as AnyRow).amount,
      }),
    };
    assert(gateway.reserve("original", external) === "send");
    assert(gateway.capture(external, 0, true) === null);
  });

  restore(backup, branch);
  assert(deepEqual(await branch.reopen_twice("partial v1"), initial));
  const before = cancel ? await commit(branch, "cancel-submission") : initial;
  if (cancel) {
    const receipts = before.audit_log.filter((a) => a.event_name === "Cancel");
    assert(receipts.length === 1);
    const receipt = receipts[0];
    const cancelled = (parseJsonStrict(String(before.workflows[0].state_json)) as AnyRow).cancelled;
    assert(receipt.detail === "cancel-17" && cancelled === "cancel-17");
  }
  const imported = await branch.import_journal(candidate, before);
  assert(!imported.workflows[0].request_identity && imported.intents.length === 0);
  assert(deepEqual(gateway.dedupe_window(11), []));
  for (const step of ["repeat-start", "changed-start"]) {
    assert((await branch.kill(step)) === "EXISTS");
    assert(deepEqual(await branch.reopen_twice(`refused ${step}`), imported));
  }
  assert(gateway.reserve("restored", external) === "park");
  const changedPayload = String(external.payload_json).replace('"amount":12', '"amount":13');
  assert(changedPayload !== external.payload_json);
  const changed = { ...external, payload_json: changedPayload };
  assert(gateway.reserve("restored", changed) === "conflict");
  assert(deepEqual(gateway.inspect("requests"), [["shop", "order-1", 0]]));
  assert(deepEqual(gateway.inspect("captures"), [["shop", "order-1", 0, 12, 42]]));
  assert(deepEqual(gateway.inspect("replies"), []));
  assert(deepEqual(source.state(), active));
  return { cancellation: cancel, captures: 1, original_unchanged: true, definition: 0 };
}
