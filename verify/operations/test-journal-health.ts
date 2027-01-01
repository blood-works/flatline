#!/usr/bin/env bun
/** Restore an isolated copy and compare the queue report with typed journal rows. */
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { canonical, parseJsonStrict, toBigInt } from "../trials/trial-history.ts";
import { normalizeRow, restoreJournal, snapshotJournal } from "./_trial.ts";
import { BIAS, postgresReport, sqliteReport } from "./journal-health.ts";
import { build, profile, require, Trial, unpack, verify, withPostgres } from "./operations.ts";

function nowNs(): bigint {
  return BigInt(Date.now()) * 1_000_000n;
}

export function inspect(t: Trial, atNs: bigint, cutoffNs: bigint): Record<string, any> {
  if (t.url) {
    return postgresReport((s) => t.psql(s), atNs, cutoffNs);
  }
  return sqliteReport(join(t.folder, "journal.db"), atNs, cutoffNs);
}

export function check(t: Trial, at: bigint, cutoff: bigint): Record<string, any> {
  const before = t.state();
  const rows = unpack(before.intents!);
  const report = inspect(t, at, cutoff);
  require(canonical(t.state()) === canonical(before), "inspection changed the journal");
  const queues = new Set(report.queues.map((r: any) => r.queue));
  require(queues.size === 2 && queues.has("busy") && queues.has("minor"), "missing queue");
  for (const row of report.queues) {
    const group = rows.filter((r) => r.queue === row.queue);
    const pending = group.filter((i) => i.status === "Pending");
    const active = group.filter((i) => i.status === "InFlight");
    const unknown = group.filter((i) => i.status === "UnknownOutcome");
    const settled = group.filter((i) => i.status === "Succeeded" || i.status === "Failed");
    const old = settled.filter((i) => toBigInt(i.updated_at_ns) < cutoff).length;
    require(
      row.total === group.length &&
        row.older === old &&
        row.recent === settled.length - old &&
        row.dead === 0,
      "terminal cutoff",
    );
    require(row.pending === row.due && row.due === pending.length, "ready count");
    require(row.active === row.expired && row.expired === active.length, "expired count");
    require(
      row.lease_recoveries === row.unresolved && row.unresolved === unknown.length,
      "review counts",
    );
    for (const [subset, field, timestamp] of [
      [pending, "oldest_pending", "created_at_ns"],
      [unknown, "oldest_unknown", "updated_at_ns"],
    ] as const) {
      let oldest: bigint | null = null;
      for (const r of subset) {
        const ts = toBigInt(r[timestamp]);
        if (oldest === null || ts < oldest) oldest = ts;
      }
      const actualAt = row[`${field}_at_ns`];
      const actualAge = row[`${field}_age_ns`];
      if (oldest === null) {
        require(actualAt === null && actualAge === null, field);
      } else {
        require(toBigInt(actualAt) === oldest, field);
        require(toBigInt(actualAge) === at - oldest, field);
      }
    }
  }
  return report;
}

export function protectedWindow(
  t: Trial,
  options: { interrupt?: boolean; afterFirst?: () => void } = {},
): Record<string, any> {
  /** Enumerate reference counts in bounded pages. Never derive a delete list. */
  const at = performance.now();
  const baseMem = process.memoryUsage().heapUsed;
  let peakDelta = 0;
  let seen = 0;
  let cursor = "";
  let references = 0;

  while (true) {
    // IDs come only from the fixed synthetic work-N namespace.
    require(!cursor || /^work-[0-9]+$/.test(cursor), "unexpected ID");
    const statement = `SELECT w.workflow_id AS id,
        (SELECT count(*) FROM timers t WHERE t.workflow_id=w.workflow_id AND t.status='Scheduled') AS scheduled,
        (SELECT count(*) FROM signals s WHERE s.workflow_id=w.workflow_id) AS signals,
        (SELECT count(*) FROM intents i WHERE i.workflow_id=w.workflow_id) AS commands
      FROM workflows w WHERE w.workflow_id > '${cursor}' ORDER BY w.workflow_id LIMIT 8`;

    let page: Array<Record<string, any>>;
    if (t.url) {
      page = parseJsonStrict(
        t.psql(
          `BEGIN READ ONLY; SELECT COALESCE(json_agg(q),'[]') FROM (${statement}) q; COMMIT`,
        ),
      ) as Array<Record<string, any>>;
    } else {
      const db = new Database(join(t.folder, "journal.db"), { readonly: true, safeIntegers: true });
      try {
        page = (db.query(statement).all() as Array<Record<string, unknown>>).map(normalizeRow);
      } finally {
        db.close();
      }
    }

    const delta = Math.max(1, process.memoryUsage().heapUsed - baseMem);
    if (delta > peakDelta) peakDelta = delta;

    require(page.length <= 8, "page overflow");
    if (page.length === 0) break;
    for (const row of page) {
      require(
        row.id > cursor && row.scheduled === 1 && row.commands === 1 && row.signals === 1,
        "missing ownership reference",
      );
      references += Number(row.scheduled) + Number(row.commands) + Number(row.signals);
      cursor = row.id;
      seen += 1;
    }
    if (seen === 8 && options.afterFirst) {
      options.afterFirst();
    }
    if (options.interrupt) {
      return { finished: false, examined: seen, protected: seen };
    }
  }

  const elapsed = performance.now() - at;
  const peak = Math.max(peakDelta, 1);
  require(peak < 8 * 1024 * 1024 && elapsed < 10_000, "client inspection limit");
  return {
    finished: true,
    examined: seen,
    protected: seen,
    references,
    peak_client_bytes: peak,
    ms: Math.round(elapsed * 100) / 100,
  };
}

export async function exercise(t: Trial, copied: Trial, n: number): Promise<Record<string, any>> {
  const seedProc = Bun.spawnSync([t.binary], {
    cwd: t.folder,
    env: { ...t.env, OPS_COUNT: String(n) },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 120_000,
  });
  require(
    seedProc.exitCode === 0,
    `OPS_COUNT failed: ${new TextDecoder().decode(seedProc.stderr ?? new Uint8Array())}`,
  );
  let at = nowNs() + 1_000_000_000n;
  const pending = check(t, at, at);
  require(t.state().timers!.length === n, "waiting timers");
  const original = t.state();

  const rename = (journal: Trial, src: string, dest: string) => {
    const sql = `ALTER TABLE ${src} RENAME TO ${dest}`;
    if (journal.url) {
      journal.psql(sql);
    } else {
      const db = new Database(join(journal.folder, "journal.db"));
      try {
        db.exec(sql);
      } finally {
        db.close();
      }
    }
  };

  if (n > 8) {
    let hidden = false;
    const hideTimers = () => {
      rename(t, "timers", "unavailable");
      hidden = true;
    };
    let threw = false;
    try {
      protectedWindow(t, { afterFirst: hideTimers });
    } catch {
      threw = true;
      require(hidden, "failed before second page");
    } finally {
      if (hidden) rename(t, "unavailable", "timers");
    }
    require(threw, "missing second page accepted");
  }

  const partial = protectedWindow(t, { interrupt: true });
  require(!partial.finished && partial.protected === 8, "partial scan");
  const protection = protectedWindow(t);
  require(
    protection.protected === n && canonical(original) === canonical(t.state()),
    "unsafe retention scan",
  );

  const prof = await profile(t, 1);
  require(prof, "missing profile output");
  const [samples, metrics] = prof;
  let verified = t.state();
  verify(verified, samples, n);

  const withdraw = (trialObj: Trial, mode: string) => {
    const proc = Bun.spawnSync([trialObj.binary], {
      cwd: trialObj.folder,
      env: { ...trialObj.env, OPS_CANCEL: mode },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 60_000,
    });
    require(
      proc.exitCode === 0,
      `OPS_CANCEL=${mode} failed: ${new TextDecoder().decode(proc.stderr ?? new Uint8Array())}`,
    );
  };

  withdraw(t, "prepare");
  verified = t.state();
  const withdrawn = verified.workflows!.filter((w) => w.workflow_id === "withdrawn");
  require(withdrawn.length === 1, "withdrawal");
  const closed = withdrawn[0]!;
  require(closed.closure === "Cancelled" && closed.dedupe_key === "original", "withdrawal");

  const done = unpack(verified.intents!)
    .filter((i) => i.status === "Succeeded")
    .map((i) => toBigInt(i.updated_at_ns))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const cutoff = done[Math.floor(done.length / 2)]!;
  const maxDone = done[done.length - 1]!;
  at = (nowNs() > maxDone ? nowNs() : maxDone) + 1_000_000_000n;
  // The deadlines all predate the midpoint, including the later completions.
  require(
    unpack(verified.intents!).every((i) => toBigInt(i.next_attempt_at_ns) < cutoff),
    "due control",
  );

  const before = check(t, at, cutoff);
  const backup = snapshotJournal(t);
  restoreJournal(backup, copied);
  require(
    canonical(copied.state()) === canonical(verified) &&
      canonical(check(copied, at, cutoff)) === canonical(before),
    "restore mismatch",
  );

  for (let i = 0; i < 2; i++) {
    withdraw(copied, "replay");
    require(canonical(copied.state()) === canonical(verified), "restored withdrawal changed");
  }

  const repeatProc = Bun.spawnSync([copied.binary], {
    cwd: copied.folder,
    env: { ...copied.env, OPS_REPEAT: "1" },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 60_000,
  });
  require(
    repeatProc.exitCode === 0,
    `OPS_REPEAT failed: ${new TextDecoder().decode(repeatProc.stderr ?? new Uint8Array())}`,
  );
  const replayed = Number.parseInt(
    new TextDecoder().decode(repeatProc.stdout ?? new Uint8Array()).trim(),
    10,
  );
  require(
    replayed === 128 && canonical(copied.state()) === canonical(verified),
    "duplicate grew the journal",
  );

  const year = 365n * 24n * 60n * 60n * 1_000_000_000n;
  const later = check(copied, at + year, at);
  require(
    later.queues.reduce((sum: number, x: any) => sum + Number(x.unresolved), 0) === Math.floor(n / 4),
    "lost parked outcome",
  );

  for (const boundary of [cutoff - 1n, cutoff, cutoff + 1n]) {
    check(copied, at, boundary);
  }

  // Construct an inverted due order on the disposable branch only.
  const stamp = at - BIAS;
  const change = `UPDATE intents SET next_attempt_at_ns=${stamp} WHERE status='Succeeded' AND updated_at_ns<${cutoff - BIAS}`;
  if (copied.url) {
    copied.psql(change);
  } else {
    const db = new Database(join(copied.folder, "journal.db"));
    try {
      db.exec(change);
    } finally {
      db.close();
    }
  }
  require(
    canonical(copied.state()) !== canonical(verified) &&
      canonical(check(copied, at, cutoff)) === canonical(before),
    "used scheduled time",
  );

  // Hide the recovery history only in the copy. A read failure must not
  // produce zeroes or a successful report. Restore it and recheck.
  rename(copied, "audit_log", "unavailable");
  let inspectFailed = false;
  try {
    inspect(copied, at, cutoff);
  } catch {
    inspectFailed = true;
  } finally {
    rename(copied, "unavailable", "audit_log");
  }
  require(inspectFailed, "missing audit accepted");
  require(
    canonical(check(copied, at, cutoff)) === canonical(before) &&
      canonical(t.state()) === canonical(verified),
    "read recovery changed source",
  );

  return {
    protection,
    cancelled_reopens: 2,
    second_page_failure: n > 8,
    repeated_ids: 128,
    store: t.url ? "pg" : "sqlite",
    workflows: n,
    signals: verified.signals!.length,
    checked_boundaries: 3,
    restored: true,
    inverted: true,
    failed_read_rejected: true,
    pending,
    settled: before,
    drain_ms: metrics.drain_ms,
  };
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  if (argv.includes("-h") || argv.includes("--help")) {
    console.log("usage: bun test-journal-health.ts --pg-port <port>");
    return;
  }
  let pgPort: number | null = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--pg-port") {
      pgPort = Number.parseInt(argv[++i] ?? "", 10);
    } else {
      throw new Error(`unrecognized argument: ${argv[i]}`);
    }
  }
  require(pgPort !== null && Number.isInteger(pgPort) && pgPort >= 1 && pgPort <= 65535, "specify --pg-port");

  const work = mkdtempSync(join(tmpdir(), "flatline-jhealth-build-"));
  try {
    const [binary, evaluated] = build(work);
    for (const n of [8, 64] as const) {
      for (const live of [false, true] as const) {
        const src = mkdtempSync(join(tmpdir(), "flatline-jhealth-src-"));
        const dst = mkdtempSync(join(tmpdir(), "flatline-jhealth-dst-"));
        try {
          const runPair = async (url: string | null, backupUrl: string | null) => {
            const t = new Trial(src, binary, url);
            const restored = new Trial(dst, binary, backupUrl);
            for (const obj of [t, restored]) {
              for (const k of Object.keys(obj.env)) {
                if (k.startsWith("OPS_")) delete obj.env[k];
              }
            }
            const res = await exercise(t, restored, n);
            console.log(canonical({ evaluated, ...res }));
          };
          if (live) {
            await withPostgres(pgPort, (url) =>
              withPostgres(pgPort, (backupUrl) => runPair(url, backupUrl)),
            );
          } else {
            await runPair(null, null);
          }
        } finally {
          rmSync(src, { recursive: true, force: true });
          rmSync(dst, { recursive: true, force: true });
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
