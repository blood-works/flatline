#!/usr/bin/env bun
/** Local synthetic restart benchmark. Requires Blood, ps and a disposable PG16 port. */
import { createHash } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { cpus, platform, release, tmpdir } from "node:os";
import { join } from "node:path";

import { canonical, parseJsonStrict, toBigInt } from "../trials/trial-history.ts";
import {
  BIAS,
  findFixture,
  require,
  ROOT,
  sqliteBackup,
  Trial,
  unpack,
  withPostgres,
} from "./_trial.ts";

export { require, ROOT, Trial, unpack, withPostgres };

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
  const src = readFileSync(join(source, "store.blood"), "utf8");
  const defs = store === "pg" ? readFileSync(join(source, "codec.blood"), "utf8") : src;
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
  const helper = readFileSync(join(import.meta.dir, "operations_plan.blood.in"), "utf8").replace(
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
  const opsSrc = readFileSync(join(import.meta.dir, "operations.blood.in"), "utf8");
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

export async function profile(
  t: Trial,
  workers: number,
  interrupt = false,
  options: { phase?: string; probe?: PressureProbe } = {},
): Promise<[Array<Record<string, any>>, Record<string, any>] | undefined> {
  const phase = options.phase ?? "active";
  const probe = options.probe;
  const start = performance.now();
  const children: Array<ReturnType<typeof Bun.spawn>> = [];
  const fds: number[] = [];
  const paths: string[] = [];

  try {
    for (let i = 0; i < workers; i++) {
      const path = join(t.folder, `worker-${i}.log`);
      paths.push(path);
      const fd = openSync(path, "w");
      fds.push(fd);
      const proc = Bun.spawn([t.binary], {
        cwd: t.folder,
        env: { ...t.env, OPS_WORKER: `w${i}` },
        stdin: "pipe",
        stdout: fd,
        stderr: fd,
      });
      children.push(proc);
    }

    while (!paths.every((p) => statSync(p).size > 0)) {
      require((performance.now() - start) / 1000 < LIMITS.startup_s, "worker startup deadline");
      await Bun.sleep(5);
    }
    for (let i = 0; i < workers; i++) {
      const bytes = readFileSync(paths[i]!);
      require(
        bytes.equals(Buffer.from("READY\n")) && children[i]!.exitCode === null,
        `worker unavailable ${bytes.toString("utf8").slice(0, 300)}`,
      );
    }

    let peakRss = 0;
    let peakClients = 0;

    const measure = () => {
      const pids = children.filter((p) => p.exitCode === null).map((p) => String(p.pid));
      if (pids.length === 0) return;
      const ps = Bun.spawnSync(["ps", "-o", "rss=", "-p", pids.join(",")], {
        stdout: "pipe",
        stderr: "pipe",
        timeout: 3_000,
      });
      require(
        ps.exitCode === 0 || children.every((p) => p.exitCode !== null),
        new TextDecoder().decode(ps.stderr ?? new Uint8Array()),
      );
      const rssText = new TextDecoder().decode(ps.stdout ?? new Uint8Array()).trim();
      if (rssText) {
        const sum = rssText
          .split(/\s+/)
          .map((s) => Number.parseInt(s, 10))
          .reduce((a, b) => a + b, 0);
        if (sum > peakRss) peakRss = sum;
      }
      if (t.url) {
        const clients = probe
          ? probe.clients(t)
          : Number.parseInt(t.psql(`SELECT count(*) ${CLIENTS}`), 10);
        if (clients > peakClients) peakClients = clients;
      }
      require(peakClients <= LIMITS.connections_per_worker * workers, "connection limit");
      require(peakRss > 0 && peakRss <= LIMITS.worker_rss_kib * workers, "sampled memory limit");
    };

    measure();
    const initialRss = peakRss;
    if (t.url) {
      require(peakClients === workers, ["missing open connections", peakClients, workers]);
    }

    if (interrupt) {
      // Only the newly created, random test database's idle worker sessions.
      if (t.url) {
        const replies = t.psql(`SELECT pg_terminate_backend(pid, 3000) ${CLIENTS}`).split(/\r?\n/);
        require(
          replies.length === workers && replies.every((r) => r === "t"),
          "lost connection control",
        );
      }
      return undefined;
    }

    const runDrain = async (): Promise<[number, number]> => {
      const ready = performance.now();
      for (const proc of children) {
        const stdin = proc.stdin as import("bun").FileSink;
        stdin.write("!");
        stdin.end();
      }
      while (children.some((p) => p.exitCode === null)) {
        if ((performance.now() - ready) / 1000 >= LIMITS.drain_s) {
          const counts = paths.map((p) => readFileSync(p, "utf8").split(/\r?\n/).filter(Boolean).length - 1);
          throw new Error(
            JSON.stringify(["drain deadline", phase, "lines after READY by worker", counts]),
          );
        }
        measure();
        await Bun.sleep(10);
      }
      return [ready, performance.now()];
    };

    const [ready, end] = probe ? await probe.withCompete(t, runDrain) : await runDrain();

    await Promise.all(children.map((p) => p.exited));
    const samples: Array<Record<string, any>> = [];
    for (let i = 0; i < workers; i++) {
      const lines = readFileSync(paths[i]!, "utf8")
        .split(/\r?\n/)
        .filter((l) => l.length > 0);
      require(children[i]!.exitCode === 0, ["worker error", lines.slice(-3)]);
      require(lines.length >= 3, "missing idle polls");
      for (const line of lines.slice(1)) {
        samples.push(parseJsonStrict(line) as Record<string, any>);
      }
    }
    if (t.url) {
      require(t.psql(`SELECT count(*) ${CLIENTS}`) === "0", "pool leak");
    }
    return [
      samples,
      {
        startup_ms: Math.round((ready - start) * 100) / 100,
        drain_ms: Math.round((end - ready) * 100) / 100,
        ready_worker_rss_kib: initialRss,
        sampled_worker_rss_kib: peakRss,
        peak_pg_connections: peakClients,
      },
    ];
  } finally {
    for (const proc of children) {
      try {
        if (proc.exitCode === null) proc.kill("SIGKILL");
      } catch {
        // Ignore already-dead processes.
      }
      try {
        const stdin = proc.stdin as import("bun").FileSink | undefined;
        stdin?.end();
      } catch {
        // Ignore already-closed stdin.
      }
    }
    await Promise.all(
      children.map((proc) =>
        Promise.race([proc.exited, Bun.sleep(5_000)]),
      ),
    );
    for (const fd of fds) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors.
      }
    }
  }
}

export function distribution(values: Iterable<number | bigint>): Record<string, any> {
  const ordered = Array.from(values).sort((a, b) => {
    const ba = toBigInt(a);
    const bb = toBigInt(b);
    return ba < bb ? -1 : ba > bb ? 1 : 0;
  });
  require(ordered.length > 0, "missing timing sample");
  const out: Record<string, any> = { n: ordered.length };
  for (const q of [50, 95, 99, 99.9] as const) {
    out[`p${q}`] = ordered[Math.ceil((ordered.length * q) / 100) - 1];
  }
  return out;
}

export function verify(
  state: Record<string, Array<Record<string, any>>>,
  samples: Array<Record<string, any>>,
  n: number,
): Record<string, any> {
  const history = new Map<string, Record<string, number>>();
  for (const row of state.audit_log!) {
    const wf = String(row.workflow_id);
    const kind = String(row.kind);
    const counts = history.get(wf) ?? {};
    counts[kind] = (counts[kind] ?? 0) + 1;
    history.set(wf, counts);
  }
  const jobs = new Map<string, Record<string, any>>();
  for (const r of unpack(state.intents!)) {
    jobs.set(String(r.workflow_id), r);
  }
  require(
    jobs.size === state.intents!.length &&
      state.intents!.length === state.workflows!.length &&
      state.workflows!.length === n,
    "job count",
  );

  const expected = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const wf = `work-${i}`;
    const row = jobs.get(wf)!;
    const abandoned = i % 4 === 0;
    const key = `${wf.length}:${wf}/1/0/4:work`;
    const status = abandoned ? "UnknownOutcome" : "Succeeded";
    require(
      row.idempotency_key === key &&
        row.status === status &&
        toBigInt(row.attempt) === (abandoned ? 1n : 2n) &&
        toBigInt(row.retry_attempt) === (abandoned ? 0n : 1n) &&
        row.output_json === (abandoned ? "" : String(i)) &&
        !row.lease_owner,
      row,
    );
    const events: Record<string, number> = {
      Initialized: 1,
      TransitionAccepted: 1,
      TimerFired: 1,
    };
    if (abandoned) {
      events.LeaseRecovered = 1;
    } else {
      events.ActivityCompleted = 1;
      events.ActivityRetryScheduled = 1;
      events.ActivityHeartbeated = 1;
      const pairKey = JSON.stringify([key, i % 8 === 1 ? "minor" : "busy"]);
      expected.set(pairKey, (expected.get(pairKey) ?? 0) + 1);
    }
    require(canonical(history.get(wf) ?? {}) === canonical(events), [wf, history.get(wf)]);
  }

  const observedWork = new Map<string, number>();
  for (const s of samples) {
    if (s.key) {
      const pairKey = JSON.stringify([s.key, s.queue]);
      observedWork.set(pairKey, (observedWork.get(pairKey) ?? 0) + 1);
    }
  }
  require(
    canonical(Object.fromEntries(observedWork)) === canonical(Object.fromEntries(expected)),
    "duplicated or missing work",
  );

  const timerStatuses: Record<string, number> = {};
  for (const r of state.timers!) {
    timerStatuses[r.status] = (timerStatuses[r.status] ?? 0) + 1;
  }
  require(canonical(timerStatuses) === canonical({ Fired: n }), "timer loss");

  const signalStatuses: Record<string, number> = {};
  for (const r of state.signals!) {
    signalStatuses[r.status] = (signalStatuses[r.status] ?? 0) + 1;
  }
  require(
    canonical(signalStatuses) === canonical({ InFlight: 1, Processed: 3 * n - 1 }),
    "signal loss",
  );

  const inFlightSignals = state.signals!.filter((r) => r.status === "InFlight");
  require(inFlightSignals.length === 1, "expected 1 malformed InFlight signal");
  const broken = inFlightSignals[0]!;
  const malformedSamples = samples.filter((s) => s.malformed).map((s) => s.malformed);
  require(
    broken.payload_json === "{broken" &&
      broken.signal_id === "input-0" &&
      canonical(malformedSamples) === canonical(["input-0"]),
    "malformed signal consumed",
  );

  const maintenanceChecks: Array<[string, number, number]> = [
    ["recovered", Math.floor(n / 4), LIMITS.maintenance_per_turn[0]],
    ["fired", n, LIMITS.maintenance_per_turn[1]],
    ["delivered", 3 * n - 1, LIMITS.maintenance_per_turn[2]],
  ];
  for (const [key, total, limit] of maintenanceChecks) {
    const sum = samples.reduce((acc, s) => acc + Number(s[key]), 0);
    const maxVal = samples.reduce((acc, s) => Math.max(acc, Number(s[key])), 0);
    require(sum === total && maxVal <= limit, key);
  }

  const progress: Record<string, any> = {};
  for (const queue of ["busy", "minor"] as const) {
    const rows = samples.filter((s) => s.key && s.queue === queue);
    require(rows.length > 0, `no samples for ${queue}`);
    let first = toBigInt(rows[0]!.finished_ns);
    let maxOldest = toBigInt(rows[0]!.oldest_ns);
    for (const r of rows) {
      const f = toBigInt(r.finished_ns);
      if (f < first) first = f;
      const o = toBigInt(r.oldest_ns);
      if (o > maxOldest) maxOldest = o;
    }
    require(first < BigInt(LIMITS.first_progress_s) * 1_000_000_000n, queue);
    progress[queue] = {
      count: rows.length,
      first_ms: Math.round((Number(first) / 1e6) * 100) / 100,
      max_age_ms: Math.round((Number(maxOldest) / 1e6) * 100) / 100,
    };
  }
  return progress;
}

export async function trial(
  binary: string,
  store: "sqlite" | "pg",
  port: number,
  workers: number,
  n: number,
  interrupt: boolean,
  options: { probe?: PressureProbe } = {},
): Promise<Record<string, any>> {
  const work = mkdtempSync(join(tmpdir(), "flatline-ops-trial-"));
  const runBody = async (url: string | null): Promise<Record<string, any>> => {
    const t = new Trial(work, binary, url);
    for (const k of Object.keys(t.env)) {
      if (k.startsWith("OPS_")) delete t.env[k];
    }
    const seedProc = Bun.spawnSync([binary], {
      cwd: work,
      env: { ...t.env, OPS_COUNT: String(n) },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 120_000,
    });
    require(
      seedProc.exitCode === 0,
      `OPS_COUNT failed: ${new TextDecoder().decode(seedProc.stderr ?? new Uint8Array())}`,
    );
    const before = t.state();
    const backlogPlans = plans(t);
    const intentCounts: Record<string, number> = {};
    for (const r of before.intents!) {
      intentCounts[r.status] = (intentCounts[r.status] ?? 0) + 1;
    }
    require(
      canonical(intentCounts) ===
        canonical({ InFlight: Math.floor(n / 4), Pending: Math.floor((3 * n) / 4) }),
      "seed",
    );
    if (interrupt) {
      await profile(t, workers, true);
      require(canonical(before) === canonical(t.state()), "interruption changed backlog");
    }
    const activeResult = await profile(t, workers, false, { probe: options.probe });
    require(activeResult, "missing active samples");
    const [samples, metrics] = activeResult;
    const state = t.state();
    const progress = verify(state, samples, n);
    const idleResult = await profile(t, workers, false, { phase: "idle" });
    require(idleResult, "missing idle samples");
    const [idle, idleMetrics] = idleResult;
    require(
      !idle.some((s) => s.key || s.recovered || s.fired || s.delivered || s.malformed) &&
        canonical(state) === canonical(t.state()),
      "unexpected replay",
    );
    const idlePlans = plans(t);

    // One active lease and no competing clients. Use the same progress
    // checkpoint as the saturated run. Never write into the input journal
    // until after checking the idle restart against its full snapshot.
    const controlProc = Bun.spawnSync([binary], {
      cwd: work,
      env: { ...t.env, OPS_IDLE: "1" },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 30_000,
    });
    require(
      controlProc.exitCode === 0,
      `OPS_IDLE failed: ${new TextDecoder().decode(controlProc.stderr ?? new Uint8Array())}`,
    );
    const control = parseJsonStrict(
      new TextDecoder().decode(controlProc.stdout ?? new Uint8Array()),
    ) as Array<number | bigint>;
    const after = t.state();
    const checks = after.audit_log!.filter((r) => r.workflow_id === "heartbeat-control");
    require(
      control.length === 64 &&
        checks.filter((r) => r.kind === "ActivityHeartbeated").length === 64,
      "idle control",
    );
    for (const table of Object.keys(state)) {
      const filtered = after[table]!.filter((r) => r.workflow_id !== "heartbeat-control");
      require(canonical(state[table]) === canonical(filtered), `control interfered with ${table}`);
    }

    const latencyNs: Record<string, any> = {};
    for (const [phase, rows] of [
      ["active", samples],
      ["idle", idle],
    ] as const) {
      const ops = phase === "active" ? ["claim", "review", "heartbeat"] : ["claim", "review"];
      for (const op of ops) {
        const vals = rows
          .filter((s) => op !== "heartbeat" || s.key)
          .map((s) => s[`${op}_ns`] as number | bigint);
        latencyNs[`${phase}_${op}`] = distribution(vals);
      }
    }

    return {
      plans: { backlog: backlogPlans, idle: idlePlans },
      store,
      workers,
      size: n,
      interrupted: interrupt,
      progress,
      items_per_s: Math.round(((750 * n) / metrics.drain_ms) * 100) / 100,
      active: metrics,
      idle: idleMetrics,
      idle_heartbeat_ns: distribution(control),
      latency_ns: latencyNs,
    };
  };

  try {
    if (store === "pg") {
      return await withPostgres(port, (url) => runBody(url));
    }
    return await runBody(null);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  if (argv.includes("-h") || argv.includes("--help")) {
    console.log("usage: bun operations.ts --pg-port <port> [--size {64|128|256}]");
    return;
  }
  let pgPort: number | null = null;
  let size = 128;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--pg-port") {
      pgPort = Number.parseInt(argv[++i] ?? "", 10);
    } else if (arg === "--size") {
      size = Number.parseInt(argv[++i] ?? "", 10);
    } else {
      throw new Error(`unrecognized argument: ${arg}`);
    }
  }
  require(pgPort !== null && Number.isInteger(pgPort) && pgPort >= 1 && pgPort <= 65535, "specify --pg-port");
  require(size === 64 || size === 128 || size === 256, "choose a tested backlog size");

  const work = mkdtempSync(join(tmpdir(), "flatline-ops-build-"));
  try {
    const [binary, evaluated] = build(work);
    const compiler = new TextDecoder()
      .decode(Bun.spawnSync(["blood", "--version"], { stdout: "pipe" }).stdout ?? new Uint8Array())
      .trim();
    const sha256 = createHash("sha256").update(readFileSync(binary)).digest("hex");
    console.log(
      canonical({
        limits: LIMITS,
        evaluated,
        os: `${platform()}-${release()}`,
        cores: cpus().length,
        compiler,
        sha256,
      }),
    );
    for (const [workers, interrupt] of [
      [1, false],
      [8, false],
      [32, false],
      [8, true],
    ] as const) {
      for (const store of ["sqlite", "pg"] as const) {
        try {
          const result = await trial(binary, store, pgPort, workers, size, interrupt);
          console.log(canonical(result));
        } catch (error) {
          throw new Error(
            `${store} size=${size} workers=${workers} interrupted=${interrupt}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
