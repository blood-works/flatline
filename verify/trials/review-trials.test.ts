/** Construct journal observations, use real synthetic-provider processes and no live stores. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { changeJsonl, createCase, saveJson } from "./_fixtures.ts";
import * as verifier from "./review-trials.ts";

const REVIEW_TRIALS_SCRIPT = join(import.meta.dir, "review-trials.ts");

function walkJsonFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkJsonFiles(full));
    else if (entry.name.endsWith(".json") || entry.name.endsWith(".jsonl")) out.push(full);
  }
  return out;
}

describe("Review", () => {
  let root = "";

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "flatline-review-trials-"));
  });

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });

  test("all cases and CLI", () => {
    for (const item of verifier.CASES) {
      createCase(root, item[0], item[1], item[2]);
    }
    const run = (expectedCode: number): any => {
      const proc = Bun.spawnSync([process.execPath, REVIEW_TRIALS_SCRIPT, root], {
        stdout: "pipe",
        stderr: "pipe",
        timeout: 10_000,
      });
      const stderr = new TextDecoder().decode(proc.stderr ?? new Uint8Array());
      const stdout = new TextDecoder().decode(proc.stdout ?? new Uint8Array());
      expect(proc.exitCode, stderr).toBe(expectedCode);
      return expectedCode !== 2 ? JSON.parse(stdout) : stderr;
    };

    const report = run(0);
    expect(report.match && report.human_review_required).toBe(true);
    const expectedCases = new Set(
      ["fulfil", "publish"].flatMap((k) =>
        ["sqlite", "pg"].flatMap((s) => ["clean", "lost-reply"].map((f) => `${k}/${s}/${f}`)),
      ),
    );
    expect(new Set(Object.keys(report.cases))).toEqual(expectedCases);
    expect(
      Object.values<any>(report.cases).reduce((sum, r) => sum + r.accepted.length, 0),
    ).toBe(16);
    for (const [name, result] of Object.entries<any>(report.cases)) {
      for (const role of verifier.WRITERS) {
        expect(result.dispositions[role].length).toBe(1);
        const [account] = result.dispositions[role];
        expect(account.receipt).toBe(result.accepted[0].receipt);
        expect(account.downstream.receipt).toBe(result.accepted[1].receipt);
        if (name.endsWith("clean")) {
          expect(account.reviews).toEqual([]);
          expect(Object.prototype.hasOwnProperty.call(account, "parked_at")).toBe(false);
        } else {
          expect(account.reviews.map((r: any) => r.decision)).toEqual([
            "Refused",
            "Refused",
            "ConfirmedSucceeded",
          ]);
        }
      }
    }

    const clean = join(root, "fulfil/pg/clean");
    const originals = new Map<string, Buffer>();
    for (const p of walkJsonFiles(clean)) {
      originals.set(p, readFileSync(p));
    }
    for (const p of originals.keys()) {
      const source = join(root, "fulfil/sqlite/clean", relative(clean, p));
      writeFileSync(p, readFileSync(source));
      if (p.endsWith(".jsonl")) {
        changeJsonl(p, (t) => {
          t[0]!.store = "pg";
        });
      }
    }
    expect(run(2)).toContain("reused operation");
    for (const [p, data] of originals.entries()) {
      writeFileSync(p, data);
    }

    const jsonlFiles = ["expected.jsonl", "historical.jsonl", "candidate.jsonl"].map((f) =>
      join(clean, f),
    );
    for (const file of jsonlFiles) {
      changeJsonl(file, (t) => {
        t[0]!.seed = 32;
      });
    }
    expect(run(2)).toContain("seed");
    for (const file of jsonlFiles) {
      changeJsonl(file, (t) => {
        t[0]!.seed = 31;
      });
    }

    const path = join(root, "publish/pg/lost-reply/candidate.jsonl");
    const original = readFileSync(path);
    changeJsonl(path, (x) => {
      x[0]!.revision = "wrong-build";
    });
    expect(run(2)).toContain("inconsistent writer");
    writeFileSync(path, original);

    changeJsonl(path, (x) => {
      x[0]!.store = "sqlite";
    });
    expect(run(2)).toContain("mismatched store");
    writeFileSync(path, original);

    changeJsonl(path, (x) => {
      x[0]!.revision = "historical-build";
      x[0]!.flatline = "0.1.0";
    });
    expect(run(2)).toContain("identical writer");
    writeFileSync(path, original);

    changeJsonl(path, (x) => {
      x[2]!.timers = { retry: 77 };
    });
    const wrong = run(1);
    expect([wrong.case, wrong.source, wrong.first.index, wrong.first.field]).toEqual([
      "publish/pg/lost-reply",
      "candidate",
      1,
      "timers",
    ]);

    renameSync(path, path.replace(/\.jsonl$/, ".missing"));
    expect(run(2)).toContain("publish/pg/lost-reply");
  });

  test("agreeing exports still have to run the kit inputs", () => {
    for (const [kind, value] of [
      ["fulfil", 12],
      ["publish", 8],
    ] as const) {
      const folder = createCase(root, kind, "sqlite", "lost-reply", undefined, value);
      expect(() => verifier.checkCase(folder, [kind, "sqlite", "lost-reply"])).toThrow(
        /wrong application plan/,
      );
    }
  });

  test("agreeing traces must explain provider", () => {
    const folder = createCase(root, "fulfil");
    const traces = new Map<string, Buffer>();
    for (const name of ["expected.jsonl", "historical.jsonl", "candidate.jsonl"]) {
      const p = join(folder, name);
      traces.set(p, readFileSync(p));
    }

    const early = (x: Array<Record<string, any>>) => {
      for (const table of ["requests", "effects", "commands", "payloads", "attempts"] as const) {
        x[3]![table] = x[8]![table];
        x[8]![table] = table === "attempts" ? {} : [];
      }
    };

    const edits: Array<(x: Array<Record<string, any>>) => void> = [
      (x) => {
        for (const row of x.slice(1)) {
          row.requests = [];
          row.effects = [];
        }
      },
      (x) => {
        x[1]!.requests[0].value = 1;
      },
      (x) => {
        x[1]!.effects[0].receipt = true;
      },
      (x) => {
        x[1]!.receipts = { "fulfil-1": 1 };
      },
      (x) => {
        x[6]!.operator.actor = "different";
      },
      (x) => {
        x[7]!.operator = null;
      },
      (x) => {
        x.at(-1)!.receipts = {};
      },
      (x) => {
        x[7]!.receipts = {};
      },
      (x) => {
        x[9]!.receipts = { "fulfil-1": 1 };
      },
      (x) => {
        x[2]!.commands = ["unrecorded"];
        x[2]!.payloads = [31];
      },
      (x) => {
        x[1]!.commands = ["other"];
      },
      (x) => {
        x[1]!.payloads = [12];
      },
      (x) => {
        x[2]!.commands = ["fulfil-1"];
        x[2]!.payloads = [1200];
      },
      (x) => {
        x[1]!.attempts = { "fulfil-1": 2 };
      },
      early,
    ];

    for (let idx = 0; idx < edits.length; idx++) {
      for (const [p, original] of traces.entries()) {
        writeFileSync(p, original);
        changeJsonl(p, edits[idx]!);
      }
      expect(
        () => verifier.checkCase(folder, ["fulfil", "sqlite", "lost-reply"]),
        `edit ${idx}`,
      ).toThrow();
    }
  });

  test("clean and lost ledgers cannot be substituted", () => {
    for (const scenario of ["clean", "lost-reply"] as const) {
      const folder = createCase(root, "publish", "sqlite", scenario);
      for (const writer of verifier.WRITERS) {
        const finalPath = join(folder, writer, "final.json");
        const original = JSON.parse(readFileSync(finalPath, "utf8"));
        const actions: Array<(r: any) => void> = [
          (r) => {
            r.requests[0].lost = scenario === "clean" ? 1 : 0;
          },
          (r) => {
            r.effects.pop();
          },
          (r) => {
            r.requests.push(r.requests[0]);
          },
          (r) => {
            r.requests[1].value = 91;
          },
        ];
        for (const action of actions) {
          const broken = structuredClone(original);
          action(broken);
          saveJson(finalPath, broken);
          expect(() => verifier.checkCase(folder, ["publish", "sqlite", scenario])).toThrow(
            new RegExp(writer),
          );
        }
        saveJson(finalPath, original);
        if (scenario === "clean") {
          const parkedPath = join(folder, writer, "parked.json");
          saveJson(parkedPath, original);
          expect(() => verifier.checkCase(folder, ["publish", "sqlite", scenario])).toThrow(
            new RegExp(writer),
          );
          unlinkSync(parkedPath);
        }
      }
    }
  });

  test("agreement cannot override parked evidence", () => {
    const folder = createCase(root, "publish");
    const originals = new Map<string, Buffer>();
    for (const name of ["expected.jsonl", "historical.jsonl", "candidate.jsonl"]) {
      const p = join(folder, name);
      originals.set(p, readFileSync(p));
    }

    const earlyCommand = (trace: Array<Record<string, any>>) => {
      for (const key of ["commands", "payloads"] as const) {
        trace[5]![key] = trace[8]![key];
        trace[8]![key] = [];
      }
    };
    const skipRestart = (trace: Array<Record<string, any>>) => {
      trace.splice(2, 1);
      trace[0]!.steps -= 1;
    };

    const alters: Record<string, (t: Array<Record<string, any>>) => void> = {
      "missing park audit": (t) => {
        t[1]!.audit = [];
      },
      "unplanned parked key": (t) => {
        t[1]!.audit[0].idempotency_key = "other";
      },
      "duplicate parking": (t) => {
        t[2]!.audit = t[1]!.audit;
      },
      "silent retry": (t) => {
        t[5]!.audit = [{ kind: "ActivityRetryScheduled" }];
      },
      "missing completion": (t) => {
        t[8]!.audit = [];
      },
      "skipped restart": skipRestart,
      "released on refusal": (t) => {
        t[6]!.state = "Succeeded";
      },
      "changed parked revision": (t) => {
        t[4]!.revision = 2;
      },
      "unexplained attempt": (t) => {
        t[5]!.attempts = { "publish-1": 2 };
      },
      "early follow-up command": earlyCommand,
      "unrecorded success": (t) => {
        t[7]!.audit = [];
      },
      "wrong audit actor": (t) => {
        t[7]!.audit[0].detail.evidence.actor = "other";
      },
      "wrong audit attempt": (t) => {
        t[7]!.audit[0].detail.expected_attempt = true;
      },
      "wrong audit command": (t) => {
        t[7]!.audit[0].idempotency_key = "publish-2";
      },
      "replayed audit": (t) => {
        t[8]!.audit = t[7]!.audit;
      },
      "incomplete finish": (t) => {
        t[8]!.receipts = { "publish-1": 1 };
      },
      "parked after finish": (t) => {
        t[10]!.state = "UnknownOutcome";
      },
    };

    for (const [label, alter] of Object.entries(alters)) {
      for (const [p, data] of originals.entries()) {
        writeFileSync(p, data);
        changeJsonl(p, alter);
      }
      expect(
        () => verifier.checkCase(folder, ["publish", "sqlite", "lost-reply"]),
        label,
      ).toThrow(/historical/);
    }
  });

  test("interleaved operations match their own evidence", () => {
    const selection = ["fulfil", "pg", "lost-reply"] as const;
    const folder = createCase(root, selection[0], selection[1], selection[2], ["one", "two"]);
    const report = verifier.checkCase(folder, selection);
    for (const role of verifier.WRITERS) {
      const [first, second] = report.dispositions[role];
      for (const [i, account] of [first, second].entries()) {
        expect(account.parked_at).toBe(i);
        expect(account.finished_at).toBe(14 + i);
        expect(account.downstream.receipt).toBe(3 + i);
        expect(account.reviews.map((r: any) => r.submitted.receipt)).toEqual([null, null, i + 1]);
      }
    }

    const traces = new Map<string, Buffer>();
    for (const name of ["expected.jsonl", "historical.jsonl", "candidate.jsonl"]) {
      const p = join(folder, name);
      traces.set(p, readFileSync(p));
    }
    const edits: Record<string, (t: Array<Record<string, any>>) => void> = {
      "foreign restart": (t) => {
        t[3]!.input = t[4]!.input;
      },
      "foreign audit": (t) => {
        t[1]!.audit = t[2]!.audit;
      },
      "foreign completion": (t) => {
        t[15]!.audit = t[16]!.audit;
      },
    };
    for (const [label, edit] of Object.entries(edits)) {
      for (const [p, data] of traces.entries()) {
        writeFileSync(p, data);
        changeJsonl(p, edit);
      }
      expect(() => verifier.checkCase(folder, selection), label).toThrow(/historical/);
    }

    // No receipt is released until the reviewer has the pre-review ledger
    // with all operations parked and both refusals per operation.
    const premature = (trace: Array<Record<string, any>>) => {
      [trace[12], trace[13]] = [trace[13]!, trace[12]!];
      trace[12]!.tick_ns = 11;
      trace[13]!.tick_ns = 12;
      trace[13]!.receipts = trace[12]!.receipts;
    };
    for (const [p, data] of traces.entries()) {
      writeFileSync(p, data);
      changeJsonl(p, premature);
    }
    const journals = new Map<string, Buffer>();
    for (const role of verifier.WRITERS) {
      const p = join(folder, role, "journal.json");
      journals.set(p, readFileSync(p));
    }
    for (const [p, data] of journals.entries()) {
      const journal = JSON.parse(data.toString("utf8"));
      [journal[11], journal[12]] = [journal[12], journal[11]];
      saveJson(p, journal);
    }
    expect(() => verifier.checkCase(folder, selection)).toThrow(/historical receipt released/);
    for (const [p, data] of journals.entries()) {
      writeFileSync(p, data);
    }

    // Equal counts do not prove that each request committed its own effect.
    const swap = (trace: Array<Record<string, any>>) => {
      [trace[1]!.effects, trace[2]!.effects] = [trace[2]!.effects, trace[1]!.effects];
    };
    for (const [p, data] of traces.entries()) {
      writeFileSync(p, data);
      changeJsonl(p, swap);
    }
    for (const role of verifier.WRITERS) {
      for (const name of ["parked.json", "final.json"]) {
        const p = join(folder, role, name);
        const ledger = JSON.parse(readFileSync(p, "utf8"));
        [ledger.effects[0], ledger.effects[1]] = [ledger.effects[1], ledger.effects[0]];
        saveJson(p, ledger);
      }
    }
    expect(() => verifier.checkCase(folder, selection)).toThrow(/historical unpaired effect/);
  });

  test("each writer must show what was presented", () => {
    const folder = createCase(root, "fulfil");
    for (const role of verifier.WRITERS) {
      const path = join(folder, role, "journal.json");
      const original = JSON.parse(readFileSync(path, "utf8"));
      const alters: Record<string, (j: any[]) => void> = {
        "absent refusal evidence": (j) => {
          delete j[5].submitted;
        },
        "not a negative lookup": (j) => {
          j[5].submitted.outcome = "ConfirmedSucceeded";
        },
        "late effect excluded": (j) => {
          j[5].submitted.late_effect_excluded = true;
        },
        "early receipt": (j) => {
          j[5].submitted.receipt = 1;
        },
        "wrong receipt": (j) => {
          j[6].submitted.receipt = 2;
        },
        "boolean receipt": (j) => {
          j[6].submitted.receipt = true;
        },
        "undocumented intervention": (j) => {
          j[1].submitted = j[6].submitted;
        },
      };
      for (const [label, alter] of Object.entries(alters)) {
        const data = structuredClone(original);
        alter(data);
        saveJson(path, data);
        expect(
          () => verifier.checkCase(folder, ["fulfil", "sqlite", "lost-reply"]),
          `${role}: ${label}`,
        ).toThrow(new RegExp(role));
      }
      saveJson(path, original);
    }
  });
});
