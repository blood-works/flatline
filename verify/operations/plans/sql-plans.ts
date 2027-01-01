/** SQL adapter query extraction, EXPLAIN plan capture, and operations binary builder. */
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

import {
  BIAS,
  findFixture,
  require,
  ROOT,
  sqliteBackup,
  type Trial,
} from "../_trial.ts";

const OPERATIONS_DIR = resolve(import.meta.dir, "..");

export const LIMITS = {
  startup_s: 30,
  drain_s: 45,
  first_progress_s: 15,
  worker_rss_kib: 131072,
  connections_per_worker: 1,
  maintenance_per_turn: [2, 2, 8] as const,
};

export const CLIENTS =
  "FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend'";

export interface PressureProbe {
  clients(t: Trial): number;
  withCompete<T>(t: Trial, fn: () => Promise<T>): Promise<T>;
}

export function queries(store: "sqlite" | "pg"): Array<[string, string]> {
  const source = join(ROOT, "packages/stores", store);
  const src = readFileSync(join(source, "tx/intent.blood"), "utf8");
  const defs = readFileSync(join(source, "codec.blood"), "utf8");
  const colsMatch = /const INTENT_COLS: str =\s*"([^"]+)"/.exec(defs);
  require(colsMatch, `Missing INTENT_COLS in ${store}`);
  const cols = colsMatch[1]!;

  const markers: Record<string, string> = {
    claim: "ORDER BY priority DESC, next_attempt_at_ns ASC",
    heartbeat: "UPDATE intents SET lease_expires_at_ns = ",
    review: "ORDER BY updated_at_ns ASC, idempotency_key ASC LIMIT",
    lookup:
      store === "pg"
        ? "SELECT $INTENT_COLS FROM intents WHERE idempotency_key = $1 FOR UPDATE"
        : "SELECT $INTENT_COLS FROM intents WHERE idempotency_key = ?",
  };

  const floor = -BIAS;
  const stamp = floor + 1_800_000_000_000_000_000n;
  const out: Array<[string, string]> = [];

  for (const [op, marker] of Object.entries(markers)) {
    const matching = src
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s.includes(marker));
    require(matching.length === 1, `Expected 1 query matching ${marker}, got ${matching.length}`);
    const line = matching[0]!.endsWith(",") ? matching[0]!.slice(0, -1) : matching[0]!;
    let statement = (JSON.parse(line) as string).replace("$INTENT_COLS", cols);

    if (store === "pg") {
      const values: Record<string, Array<string | bigint | number>> = {
        lookup: ["'6:work-2/1/0/4:work'"],
        claim: ["'busy'", stamp, "'w0'", "'60000000000'", "false", 1],
        review: ["'UnknownOutcome'", "''", "''", floor, "''", 8],
        heartbeat: [stamp, "'1'", stamp, "'6:work-2/1/0/4:work'"],
      };
      statement = statement.replace(/\$(\d+)/g, (_, idx) => String(values[op]![Number(idx) - 1]!));
    } else {
      const values: Record<string, Array<string | bigint | number>> = {
        lookup: ["'6:work-2/1/0/4:work'"],
        claim: ["'busy'", stamp, 1],
        review: ["'UnknownOutcome'", "''", "''", "''", "''", floor, floor, "''", 8],
        heartbeat: [stamp, "'1'", stamp, "'6:work-2/1/0/4:work'"],
      };
      const qCount = (statement.match(/\?/g) ?? []).length;
      require(qCount === values[op]!.length, "SQLite bind drift");
      for (const value of values[op]!) {
        statement = statement.replace("?", String(value));
      }
    }
    require(!statement.includes(";") && !statement.includes("$"), "unexpected adapter statement");
    out.push([op, statement]);
  }
  return out;
}

export function plans(t: Trial): Record<string, any> {
  if (t.url) {
    const version = t.psql("SHOW server_version");
    require(version.startsWith("16."), version);
    const out: Record<string, any> = { version };
    for (const [op, sql] of queries("pg")) {
      out[op] = t.psql(`EXPLAIN ${sql}`).split(/\r?\n/);
    }
    return out;
  }
  sqliteBackup(join(t.folder, "journal.db"), join(t.folder, "plans.db"));
  const proc = Bun.spawnSync([t.binary], {
    cwd: t.folder,
    env: { ...t.env, OPS_PLAN: "1" },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30_000,
  });
  require(
    proc.exitCode === 0,
    `OPS_PLAN failed: ${new TextDecoder().decode(proc.stderr ?? new Uint8Array())}`,
  );
  const details = JSON.parse(new TextDecoder().decode(proc.stdout ?? new Uint8Array())) as string[];
  const ops = ["claim", "heartbeat", "review", "lookup"] as const;
  require(details.length === ops.length, "unexpected plan output length");
  const out: Record<string, any> = {
    version: "bsqlite 0.1.0 c3b7430d145ebedb7248e0b92a86780d14c8c211",
  };
  for (let i = 0; i < ops.length; i++) {
    out[ops[i]!] = details[i];
  }
  return out;
}

export function installExplain(folder: string, mainSrc: string): string {
  // Explain the adapter statements with the same embedded engine that executed them.
  const sql = queries("sqlite").map(([, statement]) => statement);
  const helper = readFileSync(join(OPERATIONS_DIR, "operations_plan.blood.in"), "utf8").replace(
    "/*QUERIES*/",
    JSON.stringify(sql),
  );
  writeFileSync(join(folder, "packages/stores/sqlite/operations_plan.blood"), helper, "utf8");
  const marker = '        if std.sys.Env.var("FLATLINE_PG_URL")';
  const count = mainSrc.split(marker).length - 1;
  require(count === 1, "changed driver");
  return mainSrc.replace(
    marker,
    `        if std.sys.Env.var("OPS_PLAN").is_some() {
            let info = flatline.store.sqlite.explain_operations()?
            std.sys.Stdio.write_out(std.bytes.of_str(info))?
            return
        }
${marker}`,
  );
}

export function build(folder: string): [string, string] {
  for (const item of ["workspace.blood", "package.lock", "blood-lint.json"]) {
    copyFileSync(join(ROOT, item), join(folder, item));
  }
  for (const pkg of ["packages", "apps/cli", "apps/dev-cli", "apps/bench", "apps/sim"]) {
    cpSync(join(ROOT, pkg), join(folder, pkg), { recursive: true });
  }
  const demo = join(folder, "apps/demo");
  mkdirSync(demo, { recursive: true });
  copyFileSync(join(ROOT, "apps/demo/package.blood"), join(demo, "package.blood"));
  const driver = readFileSync(findFixture("fault_writer.blood.in"), "utf8");
  const mainStart = driver.indexOf("pub fn main()");
  require(mainStart >= 0, "missing pub fn main() in fault_writer.blood.in");
  const main = installExplain(folder, driver.slice(mainStart));
  const opsSrc = readFileSync(join(OPERATIONS_DIR, "operations.blood.in"), "utf8");
  writeFileSync(join(demo, "main.blood"), `${opsSrc}\n${main}`, "utf8");

  const check = Bun.spawnSync(["blood", "--frozen", "--json", "check"], {
    cwd: folder,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 300_000,
  });
  require(
    check.exitCode === 0,
    `blood check failed: ${new TextDecoder().decode(check.stderr ?? new Uint8Array())}`,
  );
  const report = JSON.parse(new TextDecoder().decode(check.stdout ?? new Uint8Array())) as {
    head: string;
    evaluated: string;
    ok: boolean;
  };
  require(report.head === report.evaluated && report.ok, "stale compiler result");

  const lint = Bun.spawnSync(["blood", "--frozen", "lint", "apps/demo/main.blood"], {
    cwd: folder,
    stdout: "ignore",
    stderr: "pipe",
    timeout: 300_000,
  });
  require(
    lint.exitCode === 0,
    `blood lint failed: ${new TextDecoder().decode(lint.stderr ?? new Uint8Array())}`,
  );

  const binary = join(folder, "ops");
  const built = Bun.spawnSync(
    ["blood", "--frozen", "build", "flatline.example.demo.main", "-o", binary],
    {
      cwd: folder,
      stdout: "ignore",
      stderr: "pipe",
      timeout: 300_000,
    },
  );
  require(
    built.exitCode === 0,
    `blood build failed: ${new TextDecoder().decode(built.stderr ?? new Uint8Array())}`,
  );
  return [binary, report.evaluated];
}
