/** Real provider processes, constructed journal exports. No independent reviewer implied. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { match, PHASES } from "./review.ts";

const HERE = import.meta.dir;
const PROVIDER = join(HERE, "provider.ts");
const REVIEW = join(HERE, "review.ts");

function checkpoints(
  kind: string,
  op: string,
  value: number,
  receipt: number,
  child: number,
): Array<Record<string, any>> {
  const plan: Array<Record<string, any>> = [];
  for (let i = 0; i < PHASES.length; i++) {
    const phase = PHASES[i]!;
    const row: Record<string, any> = {
      phase,
      kind,
      operation: op,
      command: `${kind}-1`,
      attempt: 1,
      value,
      revision: 1,
      status: "UnknownOutcome",
      receipt: null,
      downstream: null,
    };
    if (phase === "stale" || phase === "insufficient" || phase === "review") {
      Object.assign(row, {
        actor: "operator",
        reference: `report-${phase}-${op}`,
        reviewed_attempt: phase === "stale" ? 0 : 1,
        decision: phase === "review" ? "ConfirmedSucceeded" : "Refused",
      });
    }
    if (i >= 6) {
      Object.assign(row, { status: "Succeeded", receipt });
    }
    if (i >= 7) {
      Object.assign(row, {
        revision: 2,
        downstream: { command: `${kind}-2`, attempt: 1, receipt: child },
      });
    }
    plan.push(row);
  }
  return plan;
}

describe("Evidence", () => {
  let folder = "";
  let db = "";

  function invoke(args: string[], expectedCode = 0): any {
    const proc = Bun.spawnSync([process.execPath, PROVIDER, db, ...args], {
      stdout: "pipe",
      stderr: "pipe",
      timeout: 10_000,
    });
    const stderr = new TextDecoder().decode(proc.stderr ?? new Uint8Array());
    const stdout = new TextDecoder().decode(proc.stdout ?? new Uint8Array());
    expect(proc.exitCode, stderr).toBe(expectedCode);
    return stdout ? JSON.parse(stdout) : null;
  }

  function record(): [
    Array<Record<string, any>>,
    Record<string, any>,
    Record<string, any>,
    Array<Record<string, any>>,
  ] {
    const plan: Array<Record<string, any>> = [];
    const events: Array<Record<string, any>> = [];
    for (const [kind, , value] of [
      ["fulfil", "ship", 1200],
      ["publish", "notify", 7],
    ] as const) {
      const op = "sample";
      plan.push({ kind, operation: op, value });
      expect(
        invoke(["issue", kind, op, `${kind}-1`, "1", String(value), "--lose-reply"], 75),
      ).toBeNull();
    }
    const parked = invoke(["ledger"]);
    const children = ["ship", "notify"] as const;
    expect(parked.effects.length).toBe(children.length);
    for (let i = 0; i < parked.effects.length; i++) {
      const effect = parked.effects[i]!;
      const child = children[i]!;
      const { kind, operation: op, value, receipt } = effect;
      const sent = invoke(["issue", child, op, `${kind}-2`, "1", String(receipt)]);
      expect(sent.result).toBe("accepted");
      events.push(...checkpoints(kind, op, value, receipt, sent.receipt));
    }
    return [plan, parked, invoke(["ledger"]), events];
  }

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "flatline-review-"));
    db = join(folder, "reviewer");
    invoke(["init"]);
  });

  afterEach(() => {
    if (folder) rmSync(folder, { recursive: true, force: true });
  });

  test("review CLI and undocumented duplicate", () => {
    const [plan, parked, ledger, events] = record();
    const files = ["plan.json", "parked.json", "ledger.json", "journal.json"].map((name) =>
      join(folder, name),
    );
    const data = [plan, parked, ledger, events];
    for (let i = 0; i < files.length; i++) {
      writeFileSync(files[i]!, JSON.stringify(data[i]), "utf8");
    }
    const proc = Bun.spawnSync([process.execPath, REVIEW, ...files], {
      stdout: "pipe",
      stderr: "pipe",
      timeout: 10_000,
    });
    const stderr = new TextDecoder().decode(proc.stderr ?? new Uint8Array());
    const stdout = new TextDecoder().decode(proc.stdout ?? new Uint8Array());
    expect(proc.exitCode, stderr).toBe(0);
    const report = JSON.parse(stdout);
    expect([report.matched.length, report.requests, report.effects]).toEqual([2, 4, 4]);
    expect(report.human_review_required).toBe(true);
    expect(invoke(["ledger"])).toEqual(ledger);

    invoke(["issue", "publish", "sample", "another", "2", "7"]);
    expect(() => match(plan, parked, invoke(["ledger"]), events)).toThrow(
      /duplicate provider request/,
    );
  });

  test("early or foreign follow-up", () => {
    invoke(["issue", "ship", "sample", "order", "1", "1"], 2);
    const receipt = invoke(["issue", "fulfil", "sample", "payment", "1", "1200"]).receipt;
    invoke(["issue", "ship", "other", "changed", "1", String(receipt)], 2);
    invoke(["issue", "notify", "sample", "foreign", "1", String(receipt)], 2);
    const ledger = invoke(["ledger"]);
    expect(ledger.effects.length).toBe(1);
    expect(ledger.requests.map((r: any) => r.result)).toEqual([
      "conflict",
      "accepted",
      "conflict",
      "conflict",
    ]);
  });

  test("ledger and journal mutations", () => {
    const original = record();
    const alterations: Array<
      (
        p: Array<Record<string, any>>,
        b: Record<string, any>,
        l: Record<string, any>,
        j: Array<Record<string, any>>,
      ) => void
    > = [
      (p) => {
        p.pop();
      },
      (_p, b, l) => {
        Object.assign(b, l);
      },
      (_p, b) => {
        b.effects[0].value = 13;
      },
      (_p, _b, l) => {
        l.requests.pop();
      },
      (_p, _b, l) => {
        l.effects.pop();
      },
      (_p, _b, l) => {
        l.effects[0].value = 12;
      },
      (_p, _b, l) => {
        l.requests[0].attempt = true;
      },
      (_p, _b, l) => {
        l.requests[0].lost = 0;
      },
      (_p, _b, _l, j) => {
        j.pop();
      },
      (_p, _b, _l, j) => {
        Object.assign(j[3]!, { status: "Succeeded", receipt: 1 });
      },
      (_p, _b, _l, j) => {
        j[3]!.decision = "ConfirmedSucceeded";
      },
      (_p, _b, _l, j) => {
        j[4]!.decision = "ConfirmedSucceeded";
      },
      (_p, _b, _l, j) => {
        j[5]!.revision = 2;
      },
      (_p, _b, _l, j) => {
        j[6]!.reference = "";
      },
      (_p, _b, _l, j) => {
        j[6]!.receipt = 3;
      },
      (_p, _b, _l, j) => {
        j[6]!.reviewed_attempt = 0;
      },
      (_p, _b, _l, j) => {
        j[7]!.downstream.receipt = 4;
      },
      (_p, _b, _l, j) => {
        j[8]!.command = "publish-1";
      },
      (_p, _b, _l, j) => {
        j[9]!.attempt = 2;
      },
    ];

    for (let index = 0; index < alterations.length; index++) {
      const parts = structuredClone(original);
      alterations[index]!(parts[0], parts[1], parts[2], parts[3]);
      expect(() => match(parts[0], parts[1], parts[2], parts[3]), `mutation ${index}`).toThrow();
    }
  });
});
