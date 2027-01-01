#!/usr/bin/env bun
/** Create independent repair tasks. Score isolated copies with uncached Blood tests. */
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(realpathSync(fileURLToPath(import.meta.url))), "..", "..");

type CaseSpec = readonly [
  file: string,
  tests: string,
  selector: string,
  oldText: string,
  newText: string,
  brief: string,
];

// Each edit is unique in its source. Never apply edits in the developer's tree.
const CASES: Record<string, CaseSpec> = {
  retry: [
    "packages/workflow/retry.blood",
    "packages/workflow/tests/retry_ticket_tests.blood",
    "retry policy",
    "if is_final { delay_hint_ns }",
    "if !is_final { delay_hint_ns }",
    "A rate-limited client retries before the server delay floor. Preserve capped backoff, retry bounds and timestamp saturation.",
  ],
  saga: [
    "packages/patterns/saga.blood",
    "packages/patterns/tests/unit/saga_unit_tests.blood",
    "SagaTracker",
    "if active != step {",
    "if active == step {",
    "Rollback stalls on the correct acknowledgement. Preserve LIFO order and reject a wrong acknowledgement without mutating state.",
  ],
  crash: [
    "packages/workflow/store.blood",
    "packages/workflow/tests/intent_recovery_tests.blood",
    "mid-flight crash",
    "next.status = ActivityStatus.UnknownOutcome",
    "next.status = ActivityStatus.Pending",
    "In-memory worker recovery breaks after lease expiry. A possible write must stay parked, signal review and block a second claim until explicit reconciliation.",
  ],
  lease: [
    "packages/workflow/store_rules.blood",
    "packages/workflow/tests/recovery_tests.blood",
    "expired ticket",
    "if now_ns >= cur.lease_expires_at_ns {",
    "if now_ns == cur.lease_expires_at_ns {",
    "A worker reports success after its authority expired and before recovery ran. Reject both late settlement and late renewal without changing the record.",
  ],
  reconciliation: [
    "packages/workflow/store_rules.blood",
    "packages/workflow/tests/recovery_tests.blood",
    "stale reconciliation",
    '"only UnknownOutcome intents can be reconciled" }\n    }\n    if next.attempt != expected_attempt {',
    '"only UnknownOutcome intents can be reconciled" }\n    }\n    if next.attempt < expected_attempt {',
    "An old operator decision reopens a later uncertain charge. Only accept evidence for the exact attempt being reviewed.",
  ],
  sync: [
    "apps/demo/tests/domains/drive_sync_tests.blood",
    "apps/demo/tests/domains/drive_sync_tests.blood",
    "DriveChangeMachine",
    "more == !page.new_start.is_empty()",
    "more && page.new_start.is_empty()",
    "A valid Drive continuation is rejected and ambiguous pages can advance the durable cursor. Preserve atomic projection across SQLite restart.",
  ],
  payment: [
    "apps/demo/tests/domains/tiger_recovery_tests.blood",
    "apps/demo/tests/domains/tiger_recovery_tests.blood",
    "TigerProof",
    "e.attempt != attempt || e.request",
    "e.attempt > attempt || e.request",
    "A stale receipt can settle a later transfer attempt. Reject unrelated evidence and preserve the inconclusive lost-reply path.",
  ],
};

function getCase(name: string): CaseSpec {
  const spec = CASES[name];
  if (!spec) {
    throw new Error(`Unknown case: ${name}`);
  }
  return spec;
}

function fingerprint(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function copyPackageSources(srcDir: string, target: string): void {
  mkdirSync(target, { recursive: true });
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = join(srcDir, entry.name);
    const dstPath = join(target, entry.name);
    if (entry.isDirectory()) {
      copyPackageSources(srcPath, dstPath);
    } else if (entry.isFile()) {
      const ext = extname(entry.name);
      if (ext === ".blood" || ext === ".c") {
        copyFileSync(srcPath, dstPath);
      }
    }
  }
}

function workspace(dest: string): void {
  for (const name of ["workspace.blood", "package.lock", "blood-lint.json"]) {
    copyFileSync(join(ROOT, name), join(dest, name));
  }
  const wsText = readFileSync(join(ROOT, "workspace.blood"), "utf8");
  const match = wsText.match(/members:\s*(\[[^\]]+\])/);
  if (!match) {
    throw new Error("Could not parse members from workspace.blood");
  }
  const members = JSON.parse(match[1]!) as string[];
  for (const member of members) {
    copyPackageSources(join(ROOT, member), join(dest, member));
  }
}

function plant(dest: string, caseName: string): string {
  const [file, , , oldText, newText] = getCase(caseName);
  const path = join(dest, file);
  const text = readFileSync(path, "utf8");
  if (text.split(oldText).length - 1 !== 1) {
    throw new Error(`Review stale mutation for ${caseName}`);
  }
  writeFileSync(path, text.replace(oldText, newText), "utf8");
  return fingerprint(path);
}

function prepare(caseName: string, baseline: boolean): void {
  const dest = mkdtempSync(join(tmpdir(), `flatline-${caseName}-`));
  workspace(dest);
  const [file, , , , , brief] = getCase(caseName);
  const task = {
    case: caseName,
    file,
    brief,
    initial: plant(dest, caseName),
    baseline,
  };
  const skills = baseline ? ["blood"] : ["blood", "blood-engineering", "flatline"];
  for (const skill of skills) {
    cpSync(join(ROOT, ".agents/skills", skill), join(dest, ".agents/skills", skill), {
      recursive: true,
    });
  }
  if (!baseline) {
    copyFileSync(join(ROOT, "AGENTS.md"), join(dest, "AGENTS.md"));
    mkdirSync(join(dest, "docs"), { recursive: true });
    copyFileSync(join(ROOT, "docs/agents.md"), join(dest, "docs/agents.md"));
  }
  const measureDest = join(dest, "measure");
  copyFileSync(join(ROOT, "tools/agents/measure.ts"), measureDest);
  chmodSync(measureDest, 0o755);
  writeFileSync(join(dest, "assignment.json"), JSON.stringify(task, null, 2), "utf8");
  console.log(dest);
}

interface Counts {
  picked: number;
  executed: number;
  cached: number;
  passed: number;
  failed: number;
  skipped: number;
  refused: number;
}

function runCase(dest: string, caseName: string, broken = false): Counts {
  const [, tests, selector] = getCase(caseName);
  const env: Record<string, string | undefined> = { ...process.env, BLOOD_NO_VERDICT_CACHE: "1" };
  for (const key of ["FLATLINE_PG_URL", "FLATLINE_SQLITE_PATH", "DATABASE_URL"]) {
    delete env[key];
  }
  const command = ["blood", "--frozen", "--json", "test", tests, "-k", selector];
  const result = Bun.spawnSync(command, {
    cwd: dest,
    env,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 300_000,
  });
  const stdoutText = new TextDecoder().decode(result.stdout ?? new Uint8Array());
  const stderrText = new TextDecoder().decode(result.stderr ?? new Uint8Array());
  const data = JSON.parse(stdoutText) as {
    ok: boolean;
    picked: number;
    executed: number;
    cached: number;
    passed: number;
    failed: number;
    skipped: number;
    refused: number;
    choices: Array<{ observation?: { stop?: string } | null }>;
    refusals: unknown;
  };
  const counts: Counts = {
    picked: data.picked,
    executed: data.executed,
    cached: data.cached,
    passed: data.passed,
    failed: data.failed,
    skipped: data.skipped,
    refused: data.refused,
  };
  const invalid =
    counts.executed === 0 ||
    counts.executed !== counts.picked ||
    Boolean(counts.cached || counts.skipped || counts.refused) ||
    (broken &&
      (!counts.failed ||
        !data.choices.some((choice) => choice.observation?.stop === "Failed"))) ||
    (!broken && (result.exitCode !== 0 || !data.ok || counts.passed !== counts.executed));
  if (invalid) {
    throw new Error(
      JSON.stringify([
        caseName,
        broken,
        counts,
        JSON.stringify(data.refusals).slice(0, 500),
        stderrText.slice(0, 300),
      ]),
    );
  }
  return counts;
}

function check(caseName: string): void {
  const dir = mkdtempSync(join(tmpdir(), "flatline-check-"));
  try {
    workspace(dir);
    const clean = runCase(dir, caseName);
    plant(dir, caseName);
    const mutant = runCase(dir, caseName, true);
    console.log(JSON.stringify({ case: caseName, clean, mutant }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

interface MeasurementEvent {
  args: string[];
  source: string;
  start: number;
  seconds: number;
  exit: number;
  output_bytes: number;
  ok?: boolean;
  passed?: number;
  failed?: number;
  refused?: number;
}

function extractTests(text: string): string[] {
  return text.match(/^test "[\s\S]*?^\}\s*$/gm) ?? [];
}

function score(dest: string): void {
  const task = JSON.parse(readFileSync(join(dest, "assignment.json"), "utf8")) as {
    case: string;
    initial: string;
    baseline: boolean;
  };
  const caseName = task.case;
  const [file] = getCase(caseName);
  const events = readFileSync(join(dest, "measurements.jsonl"), "utf8")
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as MeasurementEvent);
  events.sort((a, b) => a.start - b.start);
  if (events.length === 0) {
    throw new Error("Measure the initial failing JSON test and a changed-source verdict");
  }
  const first = events[0]!.start;
  const end = Math.max(...events.map((e) => e.start + e.seconds));
  const changes = events.filter(
    (e) =>
      e.source !== task.initial &&
      (e.args.includes("check") || (e.args.includes("test") && !e.args.includes("--list"))),
  );
  if (
    changes.length === 0 ||
    !events.some((e) => Boolean(e.failed) && e.source === task.initial)
  ) {
    throw new Error("Measure the initial failing JSON test and a changed-source verdict");
  }
  const checks = changes.filter((e) => e.args.includes("check"));
  const candidateDigest = fingerprint(join(dest, file));
  const passed = changes.filter(
    (e) => e.source === candidateDigest && Boolean(e.passed) && Boolean(e.ok) && e.exit === 0,
  );
  if (checks.length === 0 || passed.length === 0) {
    throw new Error(
      "Measure a changed-source check and a passing JSON test for the submitted revision",
    );
  }
  const cleanDir = mkdtempSync(join(tmpdir(), "flatline-score-"));
  let verified: Counts;
  try {
    workspace(cleanDir);
    if (plant(cleanDir, caseName) !== task.initial) {
      throw new Error("Source drift. Recreate this assignment");
    }
    // Only the submitted implementation is carried over. Preserve all original tests.
    const source = readFileSync(join(dest, file), "utf8");
    const original = readFileSync(join(cleanDir, file), "utf8");
    if (JSON.stringify(extractTests(original)) !== JSON.stringify(extractTests(source))) {
      throw new Error("Existing test section changed");
    }
    writeFileSync(join(cleanDir, file), source, "utf8");
    verified = runCase(cleanDir, caseName);
  } finally {
    rmSync(cleanDir, { recursive: true, force: true });
  }
  const firstPass = passed.reduce((best, cur) =>
    cur.start + cur.seconds < best.start + best.seconds ? cur : best,
  );
  const round2 = (n: number) => Math.round(n * 100) / 100;
  console.log(
    JSON.stringify({
      case: caseName,
      baseline: task.baseline,
      verified,
      measured_calls: events.length,
      output_bytes: events.reduce((acc, e) => acc + e.output_bytes, 0),
      elapsed_seconds: round2(end - first),
      first_pass_seconds: round2(firstPass.start + firstPass.seconds - first),
      tests_at_first_pass: firstPass.passed,
      failed_rerun: events.some((e) => e.args.includes("--failed") && e.exit === 0),
      tested_symbol: passed.some((e) =>
        e.args.some((a) => a.startsWith("flatline.") && !a.includes(" ")),
      ),
      first_check_exit: checks[0]!.exit,
      refusals: events.reduce((acc, e) => acc + (e.refused ?? 0), 0),
      first_verdict_exit: changes[0]!.exit,
      revisions: new Set(changes.map((e) => e.source)).size,
      candidate: candidateDigest,
    }),
  );
}

function parseCli(argv: string[]): { action: string; target: string; baseline: boolean } {
  let baseline = false;
  const positional: string[] = [];
  for (const arg of argv) {
    if (arg === "--baseline") {
      baseline = true;
    } else if (arg === "-h" || arg === "--help") {
      console.log(
        "usage: benchmark.ts [--baseline] {prepare,score,check} target\n\n" +
          "positional arguments:\n" +
          "  {prepare,score,check}\n" +
          "  target                case name, all for check, or assignment directory for score\n\n" +
          "options:\n" +
          "  --baseline            prepare with only Blood's language skill",
      );
      process.exit(0);
    } else if (arg.startsWith("-")) {
      console.error(`Unknown option: ${arg}`);
      process.exit(2);
    } else {
      positional.push(arg);
    }
  }
  const [action, target] = positional;
  if (!action || !target || positional.length !== 2 || !["prepare", "score", "check"].includes(action)) {
    console.error("usage: benchmark.ts [--baseline] {prepare,score,check} target");
    process.exit(2);
  }
  return { action, target, baseline };
}

if (import.meta.main) {
  const { action, target, baseline } = parseCli(process.argv.slice(2));
  if (action === "prepare") {
    prepare(target, baseline);
  } else if (action === "score") {
    score(resolve(target));
  } else {
    const names = target === "all" ? Object.keys(CASES) : [target];
    for (const name of names) {
      check(name);
    }
  }
}
