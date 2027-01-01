/** Constructed author records for the offline evidence inventory. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { changeJsonl, createCase, saveJson } from "./_fixtures.ts";
import { digest, inventory, writeStoredZip } from "./trial-capture.ts";

const CAPTURE_SCRIPT = join(import.meta.dir, "trial-capture.ts");

describe("Capture", () => {
  let root = "";
  let archive = "";
  let sha = "";

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "flatline-capture-"));
    archive = join(root, "kit.zip");
    const lock = join(root, "package.lock");
    writeFileSync(lock, "fixture kit lock", "utf8");
    writeStoredZip(archive, [
      { name: "package.lock", data: readFileSync(lock) },
      {
        name: "manifest.json",
        data: JSON.stringify({
          flatline: "0.1.1",
          blood: "0.0.28",
          tag: null,
          files: { "package.lock": digest(lock) },
        }),
      },
      { name: "verify/trial-kit/trial-record.md", data: "blank" },
    ]);
    sha = digest(archive);
  });

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });

  function fixture(kind: string, store: string, scenario: string): string {
    const caseDir = createCase(root, kind, store, scenario);
    const folder = join(caseDir, "candidate");
    for (const name of ["application.log", "database.log", "trial-record.md", "package.lock"]) {
      writeFileSync(join(folder, name), `synthetic attachment ${name}`, "utf8");
    }
    writeStoredZip(join(folder, "source.zip"), [
      { name: "example/lib.blood", data: "namespace example" },
    ]);
    saveJson(join(folder, "schedule.json"), {
      seed: 31,
      workers: ["fixture"],
      scenario,
    });
    const observations = JSON.parse(readFileSync(join(folder, "journal.json"), "utf8"));
    const commands = observations.map((row: any) => ({
      operation: row.operation,
      phase: row.phase,
      command: `fixture ${row.phase}`,
      exit_code: row.decision === "Refused" ? 2 : 0,
    }));
    for (const [name, records] of [
      ["observations", observations],
      ["commands", commands],
      ["audit", [{ event: "test" }]],
    ] as const) {
      writeFileSync(
        join(folder, `${name}.jsonl`),
        records.map((r: any) => `${JSON.stringify(r)}\n`).join(""),
        "utf8",
      );
    }
    changeJsonl(join(caseDir, "candidate.jsonl"), (lines) => {
      lines[0]!.lock_sha256 = digest(join(folder, "package.lock"));
    });
    saveJson(join(folder, "run.json"), {
      application: kind,
      revision: "candidate-build",
      author: "fixture",
      provider_owner: "fixture",
      project: "trial",
      host: "test",
      compiler_sha256: "a".repeat(64),
      kit_sha256: sha,
      kit_tag: null,
      database_version: "fixture",
      durability: "fixture",
      lease_policy: "fixture",
      workers: 1,
      queue_size: 1,
      seed: 31,
      started: "2027-01-01T09:00:00+00:00",
      first_transition: "2027-01-01T09:03:00+00:00",
      missing_instructions: [],
      workarounds: [],
      interventions: [],
    });
    return caseDir;
  }

  test("clean and lost CLI", () => {
    for (const caseDir of [
      fixture("fulfil", "sqlite", "clean"),
      fixture("publish", "pg", "lost-reply"),
    ]) {
      const proc = Bun.spawnSync([process.execPath, CAPTURE_SCRIPT, caseDir, archive, sha], {
        stdout: "pipe",
        stderr: "pipe",
        timeout: 10_000,
      });
      const stderr = new TextDecoder().decode(proc.stderr ?? new Uint8Array());
      const stdout = new TextDecoder().decode(proc.stdout ?? new Uint8Array());
      expect(proc.exitCode, stderr).toBe(0);
      const result = JSON.parse(stdout);
      expect(result.human_review_required).toBe(true);
      expect(result.independent_signoff).toBe(false);
      expect(result.setup_seconds).toBe(180);
      expect("candidate/parked.json" in result.files).toBe(basename(caseDir) === "lost-reply");

      for (const name of Object.keys(result.files)) {
        const path = join(caseDir, name);
        const original = readFileSync(path);
        unlinkSync(path);
        expect(() => inventory(caseDir, archive, sha), name).toThrow();
        writeFileSync(path, original);
      }
      expect(inventory(caseDir, archive, sha)).toEqual(result);
    }
  });

  test("unusable or incomplete attachments", () => {
    const caseDir = fixture("publish", "pg", "lost-reply");
    const folder = join(caseDir, "candidate");
    const commands = readFileSync(join(folder, "commands.jsonl"), "utf8")
      .split(/\r?\n/)
      .filter((l) => l.length > 0)
      .map((l) => JSON.parse(l));
    const lines = (records: any[]) => records.map((r) => `${JSON.stringify(r)}\n`).join("");

    writeFileSync(
      join(folder, "commands.jsonl"),
      lines([{ command: "fixture setup", exit_code: 0 }, ...commands]),
      "utf8",
    );
    expect(inventory(caseDir, archive, sha).independent_signoff).toBe(false);

    const journal = JSON.parse(readFileSync(join(folder, "journal.json"), "utf8"));
    const cases: Array<[string, string]> = [
      ["source.zip", "plain text"],
      ["audit.jsonl", "null"],
      ["observations.jsonl", "{}"],
      ["schedule.json", '{"seed":32}'],
      ["commands.jsonl", "plain text"],
      ["commands.jsonl", lines([...commands.slice(0, 1), ...commands.slice(2)])],
      ["commands.jsonl", lines([{ ...commands[0], exit_code: true }, ...commands.slice(1)])],
      ["commands.jsonl", lines([{ ...commands[0], command: " " }, ...commands.slice(1)])],
      ["commands.jsonl", lines([{ ...commands[0], operation: "other" }, ...commands.slice(1)])],
      ["final.json", "null"],
      ["parked.json", "{}"],
      ["journal.json", "[]"],
      ["journal.json", JSON.stringify(journal.slice(1))],
    ];

    for (const [name, contents] of cases) {
      const path = join(folder, name);
      const original = readFileSync(path);
      writeFileSync(path, contents, "utf8");
      expect(() => inventory(caseDir, archive, sha), `${name}: ${contents.slice(0, 30)}`).toThrow();
      writeFileSync(path, original);
    }

    writeStoredZip(
      join(folder, "source.zip"),
      [
        { name: "vendor/flatline/lib.blood", data: "namespace fake" },
        { name: "package.blood", data: "Package {}" },
      ],
      { exclusive: false },
    );
    expect(() => inventory(caseDir, archive, sha)).toThrow();
  });

  test("wrong identity or incomplete setup", () => {
    const caseDir = fixture("publish", "sqlite", "lost-reply");
    const reject = () => {
      expect(() => inventory(caseDir, archive, sha)).toThrow();
    };
    const runPath = join(caseDir, "candidate/run.json");
    const original = JSON.parse(readFileSync(runPath, "utf8"));
    for (const [key, value] of [
      ["author", ""],
      ["first_transition", original.started.replace("09", "08")],
      ["kit_tag", "unauthorised"],
      ["kit_sha256", "b".repeat(64)],
      ["seed", true],
      ["interventions", null],
      ["revision", "other"],
      ["workers", false],
    ] as const) {
      saveJson(runPath, { ...original, [key]: value });
      reject();
    }
    saveJson(runPath, original);

    for (const name of ["candidate/package.lock", "candidate/trial-record.md"]) {
      const p = join(caseDir, name);
      const content = readFileSync(p);
      writeFileSync(p, "blank", "utf8");
      reject();
      writeFileSync(p, content);
    }
    expect(() => inventory(caseDir, archive, "b".repeat(64))).toThrow();
  });
});
