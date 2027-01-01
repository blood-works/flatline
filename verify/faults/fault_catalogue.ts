/** Order input checks across transaction loss, contention and a v1 live claim. */
import assert from "node:assert";

import { parseJsonStrict } from "../verdicts/history-verdict.ts";
import { deepEqual } from "../upgrades/test-journal-upgrade.ts";
import { inject } from "./fault_compensation.ts";
import {
  commit,
  Gateway,
  type TrialLike,
  type UnpackFn,
} from "./fault_operations.ts";

export async function catalogue(
  trial: TrialLike,
  unpack: UnpackFn,
  legacy: string | null = null,
): Promise<void> {
  const gateway = new Gateway(trial.folder);
  const candidate = trial.binary;
  if (legacy) trial.binary = legacy;
  await commit(trial, "order-new");
  if (!legacy) {
    trial.setup();
    await inject(trial, "order-ship", [1]);
  }
  assert((await trial.kill("order-ship")) === "rejected-shipment forbidden 0 []");
  const denied = await trial.reopen_twice("denied");
  assert(
    denied.intents.length === 0 &&
      denied.signals.length === 0 &&
      gateway.inspect("requests").length === 0,
  );
  assert(unpack(denied.workflows)[0].revision === 0);
  assert((await trial.kill("order-refresh")) === "accepted 1 []");
  const accepted = await trial.reopen_twice("self-transition");
  assert(unpack(accepted.workflows)[0].revision === 1);
  assert(denied.workflows[0].state_json === accepted.workflows[0].state_json);
  let payment: string;
  if (!legacy) {
    await inject(trial, "order-pay", [1, 2, 3, 4, 5]);
    assert(gateway.inspect("requests").length === 0);
    const results = (
      await Promise.all([trial.kill("order-pay"), trial.kill("order-pay")])
    ).sort();
    const acceptedResults = results.filter((r) => r.startsWith("accepted "));
    assert(acceptedResults.length === 1);
    payment = acceptedResults[0];
    const remaining = results.filter((r) => r !== payment);
    assert(
      deepEqual(remaining, ["CONFLICT"]) ||
        deepEqual(remaining, ["ignored-already paid 2 []"]),
      JSON.stringify(remaining),
    );
  } else {
    payment = await trial.kill("order-pay");
  }
  const keys = ["5:batch/2/0/4:exit", "5:batch/2/1/4:book", "5:batch/2/2/5:enter"];
  const jsonPart = payment.split(" ").slice(2).join(" ");
  assert(payment.startsWith("accepted 2 ") && deepEqual(parseJsonStrict(jsonPart), keys));
  const paid = await trial.reopen_twice("paid");
  assert((await trial.kill("order-pay")) === "ignored-already paid 2 []");
  const duplicate = await trial.reopen_twice("duplicate");
  assert(
    deepEqual(duplicate.intents, paid.intents) && deepEqual(duplicate.workflows, paid.workflows),
  );
  const orderedIntents = unpack(paid.intents).map((i) => [i.cmd_index, i.payload_json, i.idempotency_key]).sort((a, b) => Number(a[0]) - Number(b[0]));
  assert(deepEqual(orderedIntents, [[0, "0", keys[0]], [1, "10", keys[1]], [2, "1", keys[2]]]));
  trial.env.FAULT_KEY = keys[1];
  trial.env.FAULT_REFERENCE = "shop/catalogue-book/42";
  const pending = await commit(trial, "saga-claim");
  const books = unpack(pending.intents).filter((r) => r.activity_name === "book");
  assert(books.length === 1);
  const book = books[0];
  assert(book.status === "InFlight" && book.attempt === 1);
  const request = {
    ...book,
    payload_json: JSON.stringify({
      scope: "shop",
      operation: "catalogue-book",
      amount: Number.parseInt(String(book.payload_json), 10),
    }),
  };
  assert(gateway.reserve("order", request) === "send");
  assert(gateway.capture(request, 0, true) === null);
  if (legacy) {
    trial.binary = candidate;
    trial.env.FAULT_UPGRADE = "isolated";
    trial.read();
    delete trial.env.FAULT_UPGRADE;
    const before = await trial.reopen_twice("import");
    assert(before.workflows[0].definition_version === 0);
    const mapped = await commit(trial, "migrate");
    assert(deepEqual(mapped.intents, before.intents));
  }
  // Explicitly report uncertainty using the original attempt and owner.
  const parked = await commit(trial, "park");
  assert((await trial.kill("saga-claim")) === "NOT-CLAIMABLE");
  assert(deepEqual(await commit(trial, "recover"), parked));
  assert(deepEqual(gateway.inspect("captures"), [["shop", "catalogue-book", 0, 10, 42]]));
  const reviewed = await commit(trial, "review");
  assert(
    deepEqual(
      reviewed.intents.filter((x) => x.activity_name === "book").map((x) => x.output_json),
      ["42"],
    ),
  );
  assert(gateway.inspect("requests").length === 1 && gateway.inspect("replies").length === 0);
}
