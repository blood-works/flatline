/** Isolated operations worker builder and SQLite baseline capture runner for FL-35. */
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { arch, platform, release, tmpdir } from "node:os";
import { join } from "node:path";

import { parseJsonStrict } from "../../verdicts/history-verdict.ts";
import { normalizeInt, resolveFixturePath, ROOT, sha256Hex } from "../cluster-harness.ts";
import {
  checkPlan,
  COUNT,
  digest,
  LIMIT,
  PLAN,
  requireCondition,
  snapshot,
  sqliteQueries,
} from "./queries.ts";

function buildOperationsWorker(folder: string): [string, string] {
  for (const item of ["workspace.blood", "package.lock", "blood-lint.json"]) {
    copyFileSync(join(ROOT, item), join(folder, item));
  }
  for (const pkg of ["packages", "apps/cli", "apps/dev-cli", "apps/bench", "apps/sim"]) {
    cpSync(join(ROOT, pkg), join(folder, pkg), { recursive: true });
  }
  const demo = join(folder, "apps/demo");
  mkdirSync(demo, { recursive: true });
  copyFileSync(join(ROOT, "apps/demo/package.blood"), join(demo, "package.blood"));

  const sql = sqliteQueries();
  const planHelperPath = resolveFixturePath(
    "verify/operations/operations_plan.blood.in",
    "scripts/operations_plan.blood.in",
  );
  const helper = readFileSync(planHelperPath, "utf8").replace("/*QUERIES*/", JSON.stringify(sql));
  writeFileSync(join(folder, "packages/stores/sqlite/operations_plan.blood"), helper);

  const writerPath = resolveFixturePath(
    "verify/faults/fault_writer.blood.in",
    "scripts/fault_writer.blood.in",
  );
  const driver = readFileSync(writerPath, "utf8");
  let main = driver.slice(driver.indexOf("pub fn main()"));
  const marker = '        if std.sys.Env.var("FLATLINE_PG_URL")';
  requireCondition(main.split(marker).length - 1 === 1, "changed driver");
  main = main.replace(
    marker,
    `        if std.sys.Env.var("OPS_PLAN").is_some() {
            let info = flatline.store.sqlite.explain_operations()?
            std.sys.Stdio.write_out(std.bytes.of_str(info))?
            return
        }
${marker}`,
  );
  const opsBloodPath = resolveFixturePath(
    "verify/operations/operations.blood.in",
    "scripts/operations.blood.in",
  );
  writeFileSync(join(demo, "main.blood"), `${readFileSync(opsBloodPath, "utf8")}\n${main}`);

  const check = Bun.spawnSync(["blood", "--frozen", "--json", "check"], {
    cwd: folder,
    stdout: "pipe",
    stderr: "pipe",
  });
  requireCondition(check.exitCode === 0, `blood check failed: ${check.stderr.toString()}`);
  const report = JSON.parse(check.stdout.toString("utf8"));
  requireCondition(report.head === report.evaluated && report.ok, "stale compiler result");
  const lint = Bun.spawnSync(["blood", "--frozen", "lint", "apps/demo/main.blood"], {
    cwd: folder,
    stdout: "pipe",
    stderr: "pipe",
  });
  requireCondition(lint.exitCode === 0, `blood lint failed: ${lint.stderr.toString()}`);
  const binary = join(folder, "ops");
  const built = Bun.spawnSync(
    ["blood", "--frozen", "build", "flatline.example.demo.main", "-o", binary],
    { cwd: folder, stdout: "pipe", stderr: "pipe" },
  );
  requireCondition(built.exitCode === 0, `blood build failed: ${built.stderr.toString()}`);
  return [binary, report.evaluated];
}

function sqliteReaderVersion(): string {
  const db = new Database(":memory:");
  try {
    return String((db.query("SELECT sqlite_version() AS v").get() as { v: string }).v);
  } finally {
    db.close();
  }
}

export function capture(): Record<string, any> {
  checkPlan(PLAN);
  const source = mkdtempSync(join(tmpdir(), "fl35-src-"));
  const work = mkdtempSync(join(tmpdir(), "fl35-work-"));
  try {
    const [binary, evaluated] = buildOperationsWorker(source);
    const bloodVer = Bun.spawnSync(["blood", "--version"], { stdout: "pipe" })
      .stdout.toString("utf8")
      .trim();
    const info = {
      evaluated,
      binary_sha256: sha256Hex(readFileSync(binary)),
      blood: bloodVer,
      bun: Bun.version,
      sqlite_reader: sqliteReaderVersion(),
      platform: `${platform()}-${release()}-${arch()}`,
    };
    const runs: Array<Record<string, any>> = [];
    const origin = process.hrtime.bigint();
    let before!: Record<string, Array<Record<string, any>>>;
    let after!: Record<string, Array<Record<string, any>>>;
    for (const phase of ["seed", "drain", "reopen-1", "reopen-2"] as const) {
      const owner = randomUUID();
      const seed = phase === "seed";
      // Allowlist only the local fixture control. Never inherit a URL or fault switch.
      const env: Record<string, string> = seed ? { OPS_COUNT: String(COUNT) } : { OPS_WORKER: owner };
      const start = process.hrtime.bigint();
      const timeoutMs = Number(LIMIT[seed ? "seed_timeout_s" : "worker_timeout_s"]) * 1000;
      const proc = Bun.spawnSync([binary], {
        cwd: work,
        env,
        stdin: Buffer.from(seed ? "" : "!", "utf8"),
        stdout: "pipe",
        stderr: "pipe",
        timeout: timeoutMs,
      });
      requireCondition(
        proc.exitCode === 0,
        `${phase}: worker failed (${proc.exitCode}): ${proc.stderr.toString()}`,
      );
      const elapsed = process.hrtime.bigint() - start;
      const rawOut = proc.stdout.toString("utf8");
      const lines = rawOut.length === 0 ? [] : rawOut.split(/\r?\n/).filter((l) => l.length > 0);
      requireCondition(
        seed ? lines.length === 0 : lines[0] === "READY",
        `${phase}: worker protocol`,
      );
      let size = 0;
      for (const name of readdirSync(work)) {
        if (name.startsWith("journal.db")) {
          size += statSync(join(work, name)).size;
        }
      }
      const state = snapshot(work);
      runs.push({
        phase,
        owner,
        start_ns: normalizeInt(start - origin),
        elapsed_ns: normalizeInt(elapsed),
        bytes: size,
        journal: digest(state),
        samples: lines.slice(1).map((line) => parseJsonStrict(line)),
      });
      if (seed) before = state;
      else if (phase === "drain") after = state;
    }
    return { manifest: digest(PLAN), build: info, runs, before, after };
  } finally {
    rmSync(source, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
}
