/** Worker supervisor profiling, latency distributions, and post-drain invariant checks. */
import { closeSync, openSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { canonical, parseJsonStrict, toBigInt } from "../../trials/trial-history.ts";
import { require, type Trial, unpack } from "../_trial.ts";
import { CLIENTS, LIMITS, type PressureProbe } from "./sql-plans.ts";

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
