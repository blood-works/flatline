/** U02. Observe the historical writer's actual lease on its two boundary ticks. */
import assert from "node:assert";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { parseJsonStrict } from "../verdicts/history-verdict.ts";
import { type AnyRow, deepEqual } from "../upgrades/test-journal-upgrade.ts";
import {
  commit,
  Gateway,
  type StateRows,
  type TrialLike,
  type UnpackFn,
} from "./fault_operations.ts";

export function install_boundary_clock(dest: string, demo: string): void {
  // Only this disposable executable opts into the same clock as the PG tests.
  // Leave opening the DB, production SQL and recovery code untouched.
  const storePath = join(dest, "packages/stores/pg/store.blood");
  let text = readFileSync(storePath, "utf8");
  const marker = "priv injected_clock: bool = false";
  assert(text.split(marker).length - 1 === 1);
  writeFileSync(storePath, text.replace(marker, "priv injected_clock: bool = true"));

  const mainPath = join(demo, "main.blood");
  text = readFileSync(mainPath, "utf8");
  assert(text.split("        std.sys.Clock.Live").length - 1 === 1);
  assert(text.split("                fault_run()?").length - 1 === 2);
  text = text.replace("        std.sys.Clock.Live", "        std.sys.Clock.Test");
  writeFileSync(
    mainPath,
    text.replaceAll(
      "                fault_run()?",
      `                let tick = if std.sys.Env.var("FAULT_EQUAL").is_some() { FAULT_TTL + 1 } else { FAULT_TTL }
                std.sys.Clock.Test.reset()
                std.sys.Clock.Test.advance(std.time.nanos(tick))
                fault_run()?`,
    ),
  );
}

export async function historical_expiry(
  trial: TrialLike,
  unpack: UnpackFn,
  legacy: string,
  clock: string,
  key: string,
): Promise<Record<string, unknown>> {
  const candidate = trial.binary;
  trial.binary = legacy;
  let rows: StateRows = {};
  for (const step of ["create", "schedule", "send", "claim"]) {
    rows = await commit(trial, step);
  }
  trial.remember_approval(rows, "approval");
  await commit(trial, "advance");
  const gateway = new Gateway(trial.folder);

  function charge(r: StateRows): AnyRow {
    const matched = unpack(r.intents).filter((item) => item.idempotency_key === key);
    assert(matched.length === 1);
    return matched[0];
  }

  let original: StateRows = {};
  let first: AnyRow = {};
  let deadline: number | bigint = 0;
  await trial.hold("take-charge", (marker) => {
    assert(marker === "COMMIT");
    original = trial.state();
    first = charge(original);
    deadline = first.lease_expires_at_ns;
    assert(
      deepEqual(deadline, 3_600_000_000_001) &&
        first.status === "InFlight" &&
        first.attempt === 1,
    );
    const external = {
      ...first,
      payload_json: JSON.stringify({
        scope: "shop",
        operation: "order-1-part-1",
        amount: (parseJsonStrict(String(first.payload_json)) as AnyRow).amount,
      }),
    };
    assert(gateway.reserve("batch", external) === "send");
    assert(gateway.capture(external, 1, true) === null);
  });

  await trial.import_journal(candidate, original);
  const mapped = await commit(trial, "migrate");
  const mappedCharge = charge(mapped);
  assert(
    Object.entries(first).every(([field, value]) => deepEqual(mappedCharge[field], value)),
  );
  trial.env.FAULT_KEY = key;
  trial.env.FAULT_REFERENCE = "shop/order-1-part-1/42";
  trial.binary = clock;
  assert(deepEqual(await commit(trial, "recover"), mapped));
  assert((await trial.kill("reserve")) === "NOT-CLAIMABLE");
  assert(deepEqual(await trial.reopen_twice("last live tick"), mapped));
  trial.env.FAULT_EQUAL = "yes";
  const expired = await commit(trial, "recover");
  const row = charge(expired);
  assert(row.status === "UnknownOutcome" && deepEqual(row.updated_at_ns, deadline));
  assert(row.attempt === 1 && row.payload_json === first.payload_json);
  const audits = unpack(expired.audit_log).filter((r) => r.kind === "LeaseRecovered");
  assert(audits.length === 1);
  const audit = audits[0];
  assert(deepEqual(audit.at_ns, deadline) && audit.idempotency_key === key);
  const wakes = expired.signals.filter((s) => s.signal_name === "activity.unknown_outcome");
  assert(wakes.length === 1);
  assert((parseJsonStrict(String(wakes[0].payload_json)) as AnyRow).attempt === 1);
  trial.binary = candidate;
  delete trial.env.FAULT_EQUAL;
  assert((await trial.kill("reserve")) === "NOT-CLAIMABLE");
  assert(deepEqual(await commit(trial, "recover"), expired));
  assert(deepEqual(gateway.inspect("captures"), [["shop", "order-1-part-1", 1, 12, 42]]));
  const reviewed = await commit(trial, "review");
  const result = charge(reviewed);
  assert(
    result.status === "Succeeded" && result.attempt === 1 && result.output_json === "42",
  );
  assert((await trial.kill("reserve")) === "NOT-CLAIMABLE");
  assert(deepEqual(await trial.reopen_twice("reviewed"), reviewed));
  assert(gateway.inspect("requests").length === 1 && gateway.inspect("replies").length === 0);
  return { deadline: Number(deadline), reviewed_attempt: 1, captures: 1 };
}
