/** Isolated writer builds, local activation exercise, and runner for FL-39 / R07. */
import { Database } from "bun:sqlite";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

import { canonical } from "../../verdicts/history-verdict.ts";
import {
  buildFaultWriter,
  dbSnapshot,
  deepEqual,
  Gateway,
  sha256Hex,
  Trial,
  unpack,
  withPostgres,
  withPrepared,
} from "../cluster-harness.ts";
import {
  activation,
  armUpdateProbe,
  assertCond,
  checkBoundary,
  checkpoint,
  digest,
  FIRST,
  intentRow,
  refusal,
  release,
  replaceOnce,
  restart,
  SCOPE,
  SECOND,
  sessions,
  verify,
  VERSION,
} from "./helpers.ts";

/** Use the existing isolated fault writer. Never patch the checkout. */
export function writers(folder: string): [string, string, string] {
  const base = buildFaultWriter(folder);
  const source = dirname(base);
  const demo = join(source, "apps/demo");
  assertCond(
    readFileSync(join(demo, "package.blood"), "utf8").includes('version: "0.1.1"'),
    "demo package version mismatch",
  );
  copyFileSync(resolve(import.meta.dir, "../r07_worker.blood.in"), join(demo, "activation.blood"));
  const main = join(demo, "main.blood");
  replaceOnce(
    main,
    "        // Candidate operations",
    '        _ if step.starts_with("r07-") => return activation_step(step)?',
  );
  // Diagnostics are fixture instrumentation. Keep the underlying store error.
  replaceOnce(main, '=> "INVALID $detail"', `=> "INVALID ${VERSION} $detail"`);
  for (const backend of ["pg", "sqlite"] as const) {
    const end = `)?\n            defer flatline.store.${backend}.Store.close`;
    const handler = `) catch {
                flatline.workflow.StoreError.InvalidState { detail } => {
                    std.sys.Stdio.eprintln("INVALID ${VERSION} $detail")
                    fail flatline.workflow.StoreError.InvalidState { detail }
                }
                err => fail err
            }`;
    replaceOnce(main, end, handler + end.slice(2));
  }

  function compileWorker(name: string): string {
    const check = Bun.spawnSync(
      [
        "blood",
        "--frozen",
        "--json",
        "check",
        "apps/demo/main.blood",
        "apps/demo/activation.blood",
        "packages/workflow/protocol.blood",
        "packages/stores/pg/protocol.blood",
        "packages/stores/sqlite/protocol.blood",
      ],
      { cwd: source, stdout: "pipe", stderr: "pipe" },
    );
    const report = JSON.parse(check.stdout.toString("utf8"));
    assertCond(
      check.exitCode === 0 && report.ok && (!report.diagnostics || report.diagnostics.length === 0),
      `blood check failed for ${name}: ${JSON.stringify(report)}`,
    );
    const path = join(source, name);
    const built = Bun.spawnSync(
      ["blood", "--frozen", "build", "flatline.example.demo.main", "-o", path],
      { cwd: source, stdout: "pipe", stderr: "pipe" },
    );
    assertCond(built.exitCode === 0, `blood build failed for ${name}: ${built.stderr.toString()}`);
    console.log(
      JSON.stringify({
        scope: SCOPE,
        build: name,
        evaluated: report.evaluated,
        sha256: sha256Hex(readFileSync(path)),
      }),
    );
    return path;
  }

  const old = compileWorker("r07-v2");
  // Deliberately broken control. Startup still checks the marker, later
  // operations wrongly accept 3. Restore each file before building the reader.
  const originals = new Map<string, string>();
  for (const [backend, handle] of [
    ["pg", "conn"],
    ["sqlite", "db"],
  ] as const) {
    const path = join(source, "packages/stores", backend, "protocol.blood");
    originals.set(path, readFileSync(path, "utf8"));
    const line = `    let _ = flatline.workflow.needs_journal_install(read_protocol(mut ${handle})?, false)?`;
    replaceOnce(
      path,
      line,
      `    if read_protocol(mut ${handle})?.active_protocol == "3" { return }\n${line}`,
    );
  }
  const broken = compileWorker("r07-startup-only");
  for (const [path, original] of originals.entries()) {
    writeFileSync(path, original);
  }

  // Experimental reader only. Underlying storage layout remains exactly v2.
  replaceOnce(
    join(source, "packages/workflow/protocol.blood"),
    "    if isolated_v1 &&",
    `    if info == (JournalProtocol {
        schema_version: "2", reader_version: "2", writer_version: "2",
        active_protocol: "3", migration_state: "active"
    }) {
        return false
    }
    if isolated_v1 &&`,
  );
  writeFileSync(main, readFileSync(main, "utf8").replaceAll(VERSION, "R07 synthetic 2+3"));
  return [old, broken, compileWorker("r07-synthetic")];
}

export async function exercise(
  folder: string,
  url: string | null,
  oldBinary: string,
  readerBinary: string,
  mutation = false,
): Promise<Record<string, any>> {
  const old = new Trial(folder, oldBinary, url);
  const current = new Trial(folder, readerBinary, url);
  const db = url ?? join(folder, "journal.db");
  let store: string;
  if (url) {
    store = old.psql("SHOW server_version");
    assertCond(store.startsWith("16."), store);
  } else {
    const mem = new Database(":memory:");
    try {
      store = String((mem.query("SELECT sqlite_version() AS v").get() as { v: string }).v);
    } finally {
      mem.close();
    }
  }
  const report: Record<string, any> = {
    scope: SCOPE,
    engine: url ? "pg" : "sqlite",
    version: store,
    database: url ? new URL(url).pathname.slice(1) : basename(folder),
    refusals: [],
  };
  const gateway = new Gateway(folder);
  for (const step of ["create", "original"] as const) {
    assertCond((await old.kill(step)) === "COMMIT", `${step} did not commit`);
  }
  const previous = checkpoint(old);
  assertCond(current.read() === old.read(), "reader diverged from v2");
  assertCond(activation(old, false) === 1, "aborted activation count");
  old.reopenTwice("aborted activation");
  assertCond(deepEqual(checkpoint(old), previous), "aborted activation mutated journal");

  old.env.FAULT_KEY = FIRST;
  assertCond((await old.kill("reserve")) === "COMMIT", "reserve did not commit");
  const initial = old.state();
  const first = intentRow(initial, FIRST);
  assertCond(first.status === "InFlight" && Number(first.attempt) === 1, "first intent state");
  assertCond(intentRow(initial, SECOND).status === "Pending", "second intent state");
  assertCond(gateway.reserve("batch/1", first) === "send", "gateway reserve 1");
  assertCond(gateway.capture(first, 1, true) === null, "gateway capture 1");
  assertCond(current.read() === old.read(), "reader mismatch before activation");
  if (!mutation) {
    armUpdateProbe(old);
  }
  report.last_v2 = checkpoint(old);

  let mutationResult: Record<string, any> | null = null;
  let boundary: unknown;
  await withPrepared(current, "r07-reader", async (reader) => {
    report.reader = reader.pid;
    const prior = sessions(old);
    await withPrepared(old, "r07-claim", async (claim) => {
      const claiming = sessions(old);
      await withPrepared(old, "r07-settle", async (settle) => {
        const settling = sessions(old);
        assertCond(activation(old, true) === 1, "activation CAS failed");
        boundary = dbSnapshot(db);
        report.active = checkpoint(old);
        assertCond(activation(old, true) === 0, "second activation should be no-op");
        assertCond(deepEqual(dbSnapshot(db), boundary), "second activation changed db");
        const switched = current.reopenTwice("activated");
        report.reopened = checkpoint(current);
        checkBoundary(report.last_v2, report.active, report.reopened);
        assertCond(switched.signals.length === 1, "expected 1 activation signal");
        const [notice] = switched.signals;
        assertCond(notice.status === "Pending" && notice.signal_id === "r07", "activation notice");
        assertCond(deepEqual({ ...switched, signals: [] }, initial), "activation altered non-signal tables");

        for (const [step, child, beforeSess, openedSess] of [
          ["claim", claim, prior, claiming],
          ["settle", settle, claiming, settling],
        ] as const) {
          const detail = await release(child);
          const after = dbSnapshot(db);
          if (mutation) {
            assertCond(
              step === "claim" && detail === "COMMIT" && !deepEqual(after, boundary),
              "mutation failed to reproduce obsolete claim",
            );
            assertCond(intentRow(old.state(), SECOND).lease_owner === "obsolete", "obsolete owner");
            const [, reason] = await restart(old, "reserve");
            refusal(reason);
            mutationResult = {
              scope: SCOPE,
              engine: report.engine,
              mutation: "obsolete claim committed",
            };
            return;
          }
          refusal(detail);
          assertCond(deepEqual(after, boundary), `${step}: obsolete writer changed the journal`);
          let backend: Record<string, string> | null = null;
          if (url) {
            const added = Object.keys(openedSess).filter((k) => !(k in beforeSess));
            assertCond(added.length === 1, `expected 1 backend pid, got ${added.length}`);
            const bpid = added[0];
            const resumed = sessions(old);
            assertCond(
              deepEqual(Object.keys(resumed).sort(), Object.keys(settling).sort()) &&
                resumed[bpid] !== openedSess[bpid],
              "backend session did not resume",
            );
            backend = { pid: bpid, opened: openedSess[bpid], resumed: resumed[bpid] };
          }
          report.refusals.push({
            step,
            pid: child.pid,
            backend,
            detail,
            journal: digest(after),
          });
        }
      });
    });
    if (mutationResult) return;

    old.env.FAULT_KEY = SECOND;
    for (const step of ["reserve", "r07-settle"] as const) {
      const [pid, detail] = await restart(old, step);
      refusal(detail);
      const after = dbSnapshot(db);
      assertCond(deepEqual(after, boundary), `restart-${step} changed journal`);
      report.refusals.push({
        step: `restart-${step}`,
        pid,
        detail,
        journal: digest(after),
      });
    }
    current.env.FAULT_KEY = SECOND;
    const control = await current.kill("reserve");
    assertCond(
      url ? control.includes("r07-write") : control === "BACKEND Error.Constraint",
      control,
    );
    assertCond(deepEqual(dbSnapshot(db), boundary), "update probe altered journal");
    report.update_probe = control;
    assertCond((await release(reader)) === "COMMIT", "reader did not commit");
  });

  if (mutationResult) return mutationResult;

  current.env.FAULT_KEY = FIRST;
  assertCond((await current.kill("park")) === "COMMIT", "park did not commit");
  const parked = current.reopenTwice("unknown");
  assertCond(intentRow(parked, FIRST).status === "UnknownOutcome", "first not UnknownOutcome");
  assertCond((await current.kill("reserve")) === "NOT-CLAIMABLE", "first should not be claimable");
  assertCond(deepEqual(current.state(), parked), "not-claimable mutated state");

  current.env.FAULT_KEY = SECOND;
  assertCond((await current.kill("reserve")) === "COMMIT", "second reserve failed");
  const second = intentRow(current.state(), SECOND);
  assertCond(gateway.reserve("batch/2", second) === "send", "gateway reserve 2");
  assertCond(gateway.capture(second, 12) === 43, "gateway capture 2");
  assertCond((await current.kill("receipt")) === "COMMIT", "receipt failed");
  const final = current.reopenTwice("continued work");
  assertCond(deepEqual(intentRow(final, FIRST), intentRow(parked, FIRST)), "first intent changed");
  assertCond(deepEqual(final.workflows, initial.workflows), "workflows changed");

  report.decisions = unpack(final.intents)
    .sort((a, b) => Number(a.cmd_index) - Number(b.cmd_index))
    .map((r) => [r.idempotency_key, r.attempt, r.status, r.output_json]);
  report.audit = unpack(final.audit_log)
    .sort((a, b) => Number(a.seq) - Number(b.seq))
    .map((r) => r.kind);
  report.signals = final.signals
    .map((s) => [s.signal_name, s.status, s.processed_by])
    .sort((a, b) => (canonical(a) < canonical(b) ? -1 : canonical(a) > canonical(b) ? 1 : 0));
  report.ledger = {
    requests: gateway.inspect("requests"),
    captures: gateway.inspect("captures"),
    replies: gateway.inspect("replies"),
  };
  return report;
}

export async function run(binaries: [string, string, string], pgPort: number | null): Promise<void> {
  const [old, broken, reader] = binaries;
  const ports: Array<number | null> = pgPort !== null ? [null, pgPort] : [null];
  for (const port of ports) {
    for (const mutation of [true, false]) {
      const tmp = mkdtempSync(join(tmpdir(), "r07-run-"));
      try {
        const execWith = async (url: string | null) => {
          const result = await exercise(tmp, url, mutation ? broken : old, reader, mutation);
          if (!mutation) verify(result);
          console.log(JSON.stringify(result));
        };
        if (port !== null) {
          await withPostgres(port, execWith);
        } else {
          await execWith(null);
        }
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    }
  }
}
