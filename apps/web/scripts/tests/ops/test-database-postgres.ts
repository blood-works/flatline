/**
 * PostgreSQL 17 behavioural checks for the first three dbPostgres systems.
 *
 * Run `bun apps/web/scripts/tests/ops/test-database-postgres.ts` with Docker and a
 * cached postgres:17-alpine. All SQL runs inside one disposable offline container.
 * The lost-commit case discards the reply at the client boundary, not a crash.
 */

import { randomUUID } from "node:crypto";
import { postgres } from "../../../src/catalogue/databases/dbPostgres.ts";

type QueryFn = (sql: string, state?: string, discard?: boolean) => Promise<string | null>;
type CheckFn = (slug: string, event: string, observed: boolean) => void;

function catalogue(): Record<string, string> {
  const entries = postgres.slice(0, 3).flatMap((s) =>
    s.workflows.flatMap(([, , , , ...checks]) =>
      checks.flatMap(([slug, , , , , ...options]) =>
        options.map(([event, , end]) => [`db.${slug}/${event}`, end] as const),
      ),
    ),
  );
  return Object.fromEntries(entries);
}

function docker(...args: string[]): Buffer {
  const result = Bun.spawnSync(["docker", ...args], {
    timeout: 25_000,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `docker ${args.join(" ")} failed (${result.exitCode}): ${result.stderr.toString("utf8")}`,
    );
  }
  return Buffer.from(result.stdout);
}

async function withCluster<T>(fn: (cid: string) => Promise<T>): Promise<T> {
  // The in-container local trust rule is restricted to the private socket.
  const cid = docker(
    "run",
    "--pull",
    "never",
    "--rm",
    "--detach",
    "--network",
    "none",
    "--tmpfs",
    "/var/lib/postgresql/data",
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "postgres:17-alpine",
    "postgres",
    "-c",
    "listen_addresses=",
    "-c",
    "unix_socket_directories=/var/run/postgresql",
    "-c",
    "wal_level=logical",
    "-c",
    "statement_timeout=8000",
    "-c",
    "lock_timeout=3000",
    "-c",
    "idle_in_transaction_session_timeout=15000",
  )
    .toString("utf8")
    .trim();
  try {
    // The image starts a temporary server during initdb. Wait for PID 1 to
    // become the final postmaster before opening any test sessions.
    docker(
      "exec",
      cid,
      "sh",
      "-ec",
      `
        until [ "$(cat /proc/1/comm)" = postgres ] &&
          pg_isready -q -h /var/run/postgresql -U postgres; do sleep 0.1; done
      `,
    );
    return await fn(cid);
  } finally {
    docker("rm", "--force", cid);
  }
}

async function withSession<T>(
  cid: string,
  db: string,
  fn: (query: QueryFn) => Promise<T>,
): Promise<T> {
  // A persistent psql. Echo markers delimit responses, including expected SQL errors.
  const proc = Bun.spawn(
    [
      "docker",
      "exec",
      "-i",
      cid,
      "sh",
      "-c",
      'exec psql "$@" 2>&1',
      "sh",
      "-XqtA",
      "-U",
      "postgres",
      "-h",
      "/var/run/postgresql",
      "-d",
      db,
      "-v",
      "VERBOSITY=sqlstate",
    ],
    {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const reader = proc.stdout.getReader();
  try {
    const query: QueryFn = async (sql, state = "00000", discard = false) => {
      const marker = "END_" + randomUUID().replaceAll("-", "");
      const markerBytes = Buffer.from(marker, "utf8");
      proc.stdin.write(`${sql};\n\\echo ${marker} :SQLSTATE\n`);
      await proc.stdin.flush();

      const deadline = performance.now() + 12_000;
      const chunks: Buffer[] = [];
      let total = Buffer.alloc(0);

      while (!total.includes(markerBytes) || total[total.length - 1] !== 0x0a) {
        const remaining = deadline - performance.now();
        if (remaining <= 0) {
          throw new Error(`Timeout waiting for SQL response: ${sql}`);
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        const readResult = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`Timeout waiting for SQL response: ${sql}`)),
              remaining,
            );
          }),
        ]).finally(() => {
          if (timer !== undefined) clearTimeout(timer);
        });

        if (readResult.done || !readResult.value || readResult.value.length === 0) {
          throw new Error(`psql stream ended unexpectedly for ${sql}: ${total.toString("utf8")}`);
        }
        chunks.push(Buffer.from(readResult.value));
        total = Buffer.concat(chunks);
      }

      if (discard) {
        return null;
      }
      const response = total.toString("utf8");
      const splitIndex = response.lastIndexOf(marker);
      const body = response.slice(0, splitIndex);
      const received = response.slice(splitIndex + marker.length);
      if (received.trim() !== state || (state === "00000" && body.includes("ERROR:"))) {
        throw new Error(`Unexpected SQLSTATE/response for ${sql} (expected ${state}): ${response}`);
      }
      return body.trim();
    };
    return await fn(query);
  } finally {
    try {
      proc.stdin.end();
    } catch {
      // Ignore already-closed stdin.
    }
    try {
      reader.releaseLock();
    } catch {
      // Ignore lock release errors.
    }
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const exited = await Promise.race([
      proc.exited.then(() => true),
      new Promise<boolean>((resolve) => {
        killTimer = setTimeout(() => resolve(false), 5_000);
      }),
    ]).finally(() => {
      if (killTimer !== undefined) clearTimeout(killTimer);
    });
    if (!exited) {
      proc.kill();
      await proc.exited;
    }
  }
}

async function writeService(a: QueryFn, b: QueryFn, check: CheckFn): Promise<void> {
  await a(`CREATE TABLE ledger(id int PRIMARY KEY, version int NOT NULL);
           INSERT INTO ledger VALUES (1,0);
           CREATE TABLE commands(tenant int, cmd text, digest text, result int,
                                 PRIMARY KEY(tenant,cmd))`);
  const reserve = `INSERT INTO commands VALUES (7,'op','original',NULL)
                   ON CONFLICT (tenant,cmd) DO NOTHING RETURNING cmd`;
  const lookup = "SELECT result FROM commands WHERE tenant=7 AND cmd='op' AND digest='original'";
  await a("BEGIN ISOLATION LEVEL SERIALIZABLE READ WRITE");
  check("write-isolation", "SerializableSelected", (await a("SHOW transaction_isolation")) === "serializable");
  check("write-mode", "WritableMode", (await a("SHOW transaction_read_only")) === "off");
  check("command-reservation", "RequestInserted", (await a(reserve)) === "op");
  check(
    "command-arbiter",
    "ArbiterInferred",
    ((await a("EXPLAIN " + reserve)) ?? "").includes("Conflict Arbiter Indexes: commands_pkey"),
  );
  check("lock-nowait", "RowLocked", (await a("SELECT version FROM ledger WHERE id=1 FOR UPDATE NOWAIT")) === "0");
  check(
    "lock-nowait",
    "LockUnavailable",
    ((await b("SELECT id FROM ledger WHERE id=1 FOR UPDATE NOWAIT", "55P03")) ?? "").includes("55P03"),
  );
  const change = "UPDATE ledger SET version=version+1 WHERE id=1 AND version=0 RETURNING version";
  check("lock-version", "VersionAdvanced", (await a(change)) === "1");
  check("response-target", "UniqueResponseSource", (await a("SELECT count(*) FROM ledger WHERE id=1")) === "1");
  check(
    "response-image",
    "ResponseReturned",
    (await a(`UPDATE commands SET result=ledger.version FROM ledger
              WHERE id=1 AND tenant=7 AND cmd='op' AND digest='original' RETURNING cmd,result`)) === "op|1",
  );
  await b("BEGIN ISOLATION LEVEL REPEATABLE READ");
  if (await b(lookup)) {
    throw new Error("Uncommitted result escaped");
  }
  // Drop the reply before application logic sees a verdict. Reconcile only
  // through the authoritative key, never by assuming the write failed.
  check("commit-reply", "CommitUnknown", (await a("COMMIT", "00000", true)) === null);
  check("result-snapshot", "OldResultSnapshot", (await b(lookup)) === "");
  await b("ROLLBACK");
  check(
    "result-snapshot",
    "FreshResultSnapshot",
    (await b("SHOW transaction_isolation")) === "read committed" && (await b("SELECT pg_is_in_recovery()")) === "f",
  );
  check("result-identity", "StoredResultMatches", (await b(lookup)) === "1");
  check("result-identity", "NoMatchingResult", (await b(lookup.replace("original", "conflict"))) === "");
  check("command-reservation", "RequestSuppressed", (await b(reserve)) === "");
  check("lock-version", "VersionNotUpdated", (await b(change)) === "" && (await b(lookup)) === "1");
  check(
    "command-arbiter",
    "NoArbiter",
    ((await b(reserve.replace("(tenant,cmd)", "(digest)"), "42P10")) ?? "").includes("42P10"),
  );
  // A stale serializable attempt cannot quietly adopt a competing command.
  await a("BEGIN ISOLATION LEVEL SERIALIZABLE; SELECT count(*) FROM commands");
  const race = reserve.replace("'op'", "'race'");
  if ((await b(race)) !== "race") {
    throw new Error("Competing request did not commit");
  }
  check("command-reservation", "ReservationAborted", ((await a(race, "40001")) ?? "").includes("40001"));
  await a("ROLLBACK");
  check("lock-nowait", "RowMissing", (await b("SELECT id FROM ledger WHERE id=9 FOR UPDATE NOWAIT")) === "");
  // Hold a serializable snapshot across a competing committed update.
  await a("BEGIN ISOLATION LEVEL SERIALIZABLE");
  await a("INSERT INTO commands VALUES (7,'loser','rollback',NULL)");
  if ((await a("SELECT version FROM ledger WHERE id=1")) !== "1") {
    throw new Error("Unexpected starting revision");
  }
  await b("BEGIN ISOLATION LEVEL SERIALIZABLE");
  await b("UPDATE ledger SET version=2 WHERE id=1");
  check("commit-reply", "CommitAcknowledged", (await b("COMMIT")) === "");
  check(
    "abort-kind",
    "SerializationFailure",
    ((await a("UPDATE ledger SET version=3 WHERE id=1", "40001")) ?? "").includes("40001"),
  );
  await a("ROLLBACK");
  if ((await b("SELECT version FROM ledger")) !== "2" || (await b("SELECT cmd FROM commands WHERE cmd='loser'"))) {
    throw new Error("Aborted transaction left provisional work");
  }
  await b("BEGIN; SELECT count(*) FROM ledger");
  check(
    "write-isolation",
    "SnapshotStarted",
    ((await b("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE", "25001")) ?? "").includes("25001"),
  );
  await b("ROLLBACK");
  await b("BEGIN READ ONLY");
  check(
    "write-mode",
    "ReadOnlyMode",
    ((await b("UPDATE ledger SET version=5", "25006")) ?? "").includes("25006"),
  );
  await b("ROLLBACK");
}

async function migration(a: QueryFn, b: QueryFn, check: CheckFn): Promise<void> {
  await a("CREATE TABLE legacy(id int PRIMARY KEY); INSERT INTO legacy VALUES(1),(2)");
  await a("BEGIN; SELECT * FROM legacy");
  await b("BEGIN");
  const lock = "LOCK TABLE legacy IN ACCESS EXCLUSIVE MODE NOWAIT";
  check("expand-lock", "MigrationBlocked", ((await b(lock, "55P03")) ?? "").includes("55P03"));
  await b("ROLLBACK");
  await a("ROLLBACK");
  await b("BEGIN");
  check("expand-lock", "ExclusiveGranted", (await b(lock)) === "");
  await b("ALTER TABLE legacy ADD COLUMN new_key int; COMMIT");
  const attrs = " FROM pg_attribute WHERE attrelid='legacy'::regclass AND attname='new_key'";
  check(
    "expand-column",
    "NullableAdded",
    (await b("SELECT attnotnull,atthasdef,atttypid::regtype" + attrs)) === "f|f|integer",
  );
  check("writer-preview", "WriterProjectsKey", (await b("INSERT INTO legacy VALUES(3,30) RETURNING new_key")) === "30");
  await b("ALTER TABLE legacy ADD CONSTRAINT present CHECK(new_key IS NOT NULL) NOT VALID");
  const valid = "SELECT convalidated FROM pg_constraint WHERE conrelid='legacy'::regclass AND conname='present'";
  check(
    "pending-check",
    "PendingCheckInstalled",
    (await b(valid)) === "f" && ((await b("INSERT INTO legacy VALUES(4,NULL)", "23514")) ?? "").includes("23514"),
  );
  const validate = "ALTER TABLE legacy VALIDATE CONSTRAINT present";
  check("validate-check", "CheckViolation", ((await b(validate, "23514")) ?? "").includes("23514"));
  await a("BEGIN; SELECT * FROM legacy WHERE id=1 FOR UPDATE");
  const batch = "SELECT id FROM legacy WHERE new_key IS NULL ORDER BY id LIMIT 2 FOR UPDATE SKIP LOCKED";
  await b("CREATE TABLE progress(id int PRIMARY KEY); BEGIN");
  check("batch-lock", "BackfillCandidates", (await b(batch)) === "2");
  check(
    "backfill-count",
    "AllClaimsUpdated",
    (await b("UPDATE legacy SET new_key=id*10 WHERE id=2 RETURNING id")) === "2",
  );
  await b("INSERT INTO progress VALUES(2); COMMIT");
  check(
    "backfill-commit",
    "ChunkDurable",
    (await a("SELECT new_key FROM legacy JOIN progress USING(id)")) === "20",
  );
  check("batch-lock", "NoUnlockedCandidates", (await b(batch)) === "");
  await a("ROLLBACK");
  const repair = "UPDATE legacy SET new_key=id*10 WHERE new_key IS NULL RETURNING id";
  check("residual-scan", "ResidualKeys", (await b(repair)) === "1");
  check("residual-scan", "SweepClear", (await b(repair)) === "");
  await b(validate);
  check("validate-check", "CheckValidated", (await b(valid)) === "t");
  const build = "CREATE UNIQUE INDEX CONCURRENTLY legacy_unique ON legacy(new_key)";
  await b("BEGIN");
  check("concurrent-context", "BuildInBlock", ((await b(build, "25001")) ?? "").includes("25001"));
  await b("ROLLBACK");
  check("concurrent-context", "BuildStandalone", (await b(build)) === "");
  check(
    "concurrent-progress",
    "BuildFinished",
    (await b("SELECT count(*) FROM pg_stat_progress_create_index WHERE relid='legacy'::regclass")) === "0",
  );
  check(
    "unique-validity",
    "UniqueIndexUsable",
    (await b(`SELECT indisunique AND indisvalid AND indisready AND indislive FROM pg_index
              WHERE indexrelid='legacy_unique'::regclass`)) === "t",
  );
  await b(`BEGIN; ALTER TABLE legacy ADD CONSTRAINT legacy_unique UNIQUE USING INDEX legacy_unique;
           ALTER TABLE legacy ALTER COLUMN new_key SET NOT NULL; COMMIT`);
  check(
    "promote-unique",
    "UniqueConstraintAttached",
    (await b(`SELECT conindid='legacy_unique'::regclass FROM pg_constraint
              WHERE conrelid='legacy'::regclass AND conname='legacy_unique'`)) === "t" &&
      ((await b("INSERT INTO legacy VALUES(4,30)", "23505")) ?? "").includes("23505"),
  );
  check(
    "enforce-key",
    "NotNullCommitted",
    (await b("SELECT attnotnull" + attrs)) === "t" &&
      (await b(valid)) === "t" &&
      ((await b("INSERT INTO legacy VALUES(4,NULL)", "23502")) ?? "").includes("23502"),
  );
}

async function eventually(query: QueryFn, sql: string, expected: string): Promise<boolean> {
  const end = performance.now() + 12_000;
  while (true) {
    const value = await query(sql);
    if (value === expected) {
      return true;
    }
    if (performance.now() >= end) {
      throw new Error(`Condition not met for ${sql}: got ${JSON.stringify(value)}, expected ${JSON.stringify(expected)}`);
    }
    await Bun.sleep(100);
  }
}

async function subscriber(cid: string, pub: QueryFn, check: CheckFn): Promise<void> {
  // Two databases in the same cluster require pre-creating the slot outside
  // CREATE SUBSCRIPTION. Otherwise the connection can wait on its own DDL.
  await pub("CREATE DATABASE receiver");
  const schema = `CREATE TABLE projection(id int, visible boolean, label text,
                  PRIMARY KEY(id,visible))`;
  await pub(schema);
  await pub("INSERT INTO projection VALUES (1,true,'initial'),(2,false,'excluded')");
  await pub(`CREATE PUBLICATION scoped FOR TABLE projection WHERE (visible)
             WITH (publish='insert,update,delete')`);
  check(
    "publish-table",
    "PublishableRelation",
    (await pub("SELECT relkind,relpersistence FROM pg_class WHERE oid='projection'::regclass")) === "r|p",
  );
  check(
    "publish-actions",
    "DmlSetSelected",
    (await pub("SELECT pubinsert,pubupdate,pubdelete,pubtruncate FROM pg_publication WHERE pubname='scoped'")) ===
      "t|t|t|f",
  );
  check(
    "filter-identity",
    "FilterIdentified",
    (await pub(`SELECT pg_get_indexdef(indexrelid,2,true) FROM pg_index
                WHERE indrelid='projection'::regclass AND indisprimary`)) === "visible",
  );
  await pub("SELECT slot_name FROM pg_create_logical_replication_slot('scope_slot','pgoutput')");
  await withSession(cid, "receiver", async (sub) => {
    await sub(schema);
    const mapping = `SELECT pg_get_constraintdef(oid) FROM pg_constraint
                     WHERE conrelid='public.projection'::regclass AND contype='p'`;
    const pubMapping = await pub(mapping);
    const subMapping = await sub(mapping);
    check(
      "subscriber-identity",
      "LookupCompatible",
      pubMapping === subMapping && pubMapping === "PRIMARY KEY (id, visible)",
    );
    await sub(`CREATE SUBSCRIPTION incoming CONNECTION
               'host=/var/run/postgresql dbname=postgres user=postgres'
               PUBLICATION scoped WITH (copy_data=true, create_slot=false, slot_name=scope_slot)`);
    check(
      "subscription-slot",
      "DedicatedSlot",
      (await sub("SELECT subslotname FROM pg_subscription WHERE subname='incoming'")) === "scope_slot",
    );
    check(
      "table-sync",
      "TablesSynchronized",
      await eventually(
        sub,
        `SELECT srsubstate FROM pg_subscription_rel
         WHERE srrelid='projection'::regclass`,
        "r",
      ),
    );
    const rows = "SELECT id,label FROM projection ORDER BY id";
    check("subscription-bootstrap", "InitialCopyRequested", (await sub(rows)) === "1|initial");
    check(
      "apply-worker",
      "LeaderPresent",
      (await sub(`SELECT count(*) FROM pg_stat_subscription WHERE subname='incoming'
                  AND worker_type='apply' AND pid IS NOT NULL`)) === "1",
    );
    check(
      "subscriber-retention",
      "SlotRetained",
      (await pub(`SELECT active AND wal_status IN ('reserved','extended')
                  FROM pg_replication_slots WHERE slot_name='scope_slot'`)) === "t",
    );
    await pub("UPDATE projection SET visible=true WHERE id=2");
    await eventually(sub, rows, "1|initial\n2|excluded");
    await pub("UPDATE projection SET visible=false WHERE id=1");
    check("filter-move", "BoundaryTransformsVerified", await eventually(sub, rows, "2|excluded"));
    await pub(`BEGIN; UPDATE projection SET label='revised' WHERE id=2;
               INSERT INTO projection VALUES(3,true,'barrier'); COMMIT`);
    check(
      "apply-errors",
      "ApplyAdvancing",
      (await eventually(sub, rows, "2|revised\n3|barrier")) &&
        (await sub("SELECT apply_error_count FROM pg_stat_subscription_stats WHERE subname='incoming'")) === "0",
    );
    check(
      "missing-target",
      "ProjectionMatched",
      (await sub(rows)) === (await pub("SELECT id,label FROM projection WHERE visible ORDER BY id")),
    );
    // Once the healthy barrier is established, inject target-only loss.
    // A later replicated marker proves apply passed the missing UPDATE.
    await sub("DELETE FROM projection WHERE id=2");
    await pub(`BEGIN; UPDATE projection SET label='updated' WHERE id=2;
               INSERT INTO projection VALUES(4,true,'next-marker'); COMMIT`);
    check(
      "missing-target",
      "MissingTargetRows",
      (await eventually(sub, rows, "3|barrier\n4|next-marker")) &&
        (await pub("SELECT label FROM projection WHERE id=2")) === "updated",
    );
    await sub("DROP SUBSCRIPTION incoming");
  });
}

async function main(): Promise<void> {
  const expected = catalogue();
  const seen = new Set<string>();

  const check: CheckFn = (slug, event, observed) => {
    const key = `db.pg-${slug}/${event}`;
    if (!observed || expected[key] !== event) {
      throw new Error(`Check failed: ${key} (expected=${expected[key]}, observed=${observed})`);
    }
    seen.add(key);
  };

  await withCluster(async (cid) => {
    await withSession(cid, "postgres", async (a) => {
      await withSession(cid, "postgres", async (b) => {
        const version = await a("SHOW server_version");
        if (!version || !version.startsWith("17.")) {
          throw new Error(`Unexpected PostgreSQL version: ${version}`);
        }
        console.log("Isolated PostgreSQL", version);
        await writeService(a, b, check);
        await migration(a, b, check);
        await subscriber(cid, a, check);
      });
    });
  });

  const machines = new Set([...seen].map((s) => s.split("/")[0]));
  console.log(`Verified ${seen.size} PostgreSQL branches across ${machines.size} machines`);
}

if (import.meta.main) {
  await main();
}
