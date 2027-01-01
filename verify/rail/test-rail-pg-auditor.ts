#!/usr/bin/env bun
/**
 * Exercise a real SQLite cutover, PostgreSQL 18 crash recovery and auditor replay.
 *
 * Requires Docker. Creates only an isolated loopback database, with no production
 * URL option. Both arguments are native Blood executables, SQLite first.
 */
import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { connect as tcpConnect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { canonical, parseJsonStrict, toBigInt } from "../trials/trial-history.ts";
import { normalizeRow } from "../operations/_trial.ts";
import {
  AUDITOR,
  BANK,
  check,
  closeServer,
  ERP,
  exercise as runBaseExercise,
  LIMIT,
  reserveLoopbackPort,
  SOURCES,
  WAVE,
} from "./test-rail-auditor.ts";

// Railway uses a locally issued root CA and a separate server certificate.
// The two self-signed roots here have the same subject and different keys.
// Keep them through a server crash, but never copy private keys out of Docker.
const TLS_SERVER = `
set -eu
umask 077
if [ ! -s /tmp/server.crt ]; then
    for name in root other; do
        openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=root-ca \\
            -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign,cRLSign \\
            -keyout /tmp/$name.key -out /tmp/$name.crt
    done
    openssl req -new -newkey rsa:2048 -nodes -subj /CN=localhost \\
        -keyout /tmp/server.key -out /tmp/server.csr
    printf '%s\\n' 'basicConstraints=CA:FALSE' 'extendedKeyUsage=serverAuth' \\
        'subjectAltName=DNS:localhost,DNS:postgres.railway.internal' > /tmp/server.ext
    openssl x509 -req -in /tmp/server.csr -CA /tmp/root.crt -CAkey /tmp/root.key \\
        -CAcreateserial -extfile /tmp/server.ext -days 1 -out /tmp/server.crt
    chown postgres:postgres /tmp/server.crt /tmp/server.key
fi
umask 022
exec docker-entrypoint.sh postgres -c ssl=on \\
    -c ssl_cert_file=/tmp/server.crt -c ssl_key_file=/tmp/server.key
`;

function docker(args: string[], extraEnv?: Record<string, string>): string {
  const proc = Bun.spawnSync(["docker", ...args], {
    env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 120_000,
  });
  const stdout = new TextDecoder().decode(proc.stdout ?? new Uint8Array());
  const stderr = new TextDecoder().decode(proc.stderr ?? new Uint8Array());
  if (proc.exitCode !== 0) {
    throw new Error(`docker ${args[0]} failed (${proc.exitCode}): ${stderr || stdout}`);
  }
  return stdout.trim();
}

function tryTcpConnect(port: number, timeoutMs = 1000): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const sock = tcpConnect({ host: "127.0.0.1", port });
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error("TCP connect timeout"));
    }, timeoutMs);
    sock.once("connect", () => {
      clearTimeout(timer);
      sock.end();
      resolvePromise();
    });
    sock.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

interface DatabaseContext {
  url: string;
  sql: (query: string) => string;
  recover: () => Promise<string>;
  ca: string;
  other: string;
}

async function withDatabase<T>(
  colima: boolean,
  fn: (ctx: DatabaseContext) => Promise<T>,
): Promise<T> {
  const password = randomBytes(20).toString("hex");
  const container = docker(
    [
      "run",
      "-d",
      "--publish",
      "127.0.0.1::5432",
      "--env",
      "POSTGRES_PASSWORD",
      "postgres:18",
      "sh",
      "-c",
      TLS_SERVER,
    ],
    { POSTGRES_PASSWORD: password },
  );

  const tunnelProcs: Array<ReturnType<typeof Bun.spawn>> = [];
  const tempFiles: string[] = [];

  const closeTunnels = async () => {
    for (const proc of tunnelProcs.splice(0)) {
      try {
        proc.kill("SIGTERM");
      } catch {
        // Ignore.
      }
      await Promise.race([proc.exited, Bun.sleep(3_000)]);
    }
    for (const f of tempFiles.splice(0)) {
      rmSync(f, { force: true });
    }
  };

  try {
    const sql = (query: string) =>
      docker([
        "exec",
        container,
        "psql",
        "-XAtq",
        "-U",
        "postgres",
        "-v",
        "ON_ERROR_STOP=1",
        "-c",
        query,
      ]);

    const connect = async (): Promise<string> => {
      const deadline = performance.now() + 60_000;
      while (performance.now() < deadline) {
        try {
          // During initdb the temporary server only listens on a socket.
          docker(["exec", container, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"]);
          const portStr = docker(["port", container, "5432/tcp"]);
          const guestPort = Number.parseInt(portStr.split(":").pop()!, 10);
          let port = guestPort;
          let tunnel: ReturnType<typeof Bun.spawn> | null = null;
          if (colima) {
            // A port published on the VM's loopback may not be
            // forwarded to the host. Bind both ends to loopback.
            const reserved = await reserveLoopbackPort();
            port = reserved.port;
            await closeServer(reserved.server);

            const sshCfgProc = Bun.spawnSync(["colima", "ssh-config"], {
              stdout: "pipe",
              stderr: "pipe",
            });
            check(sshCfgProc.exitCode === 0, "colima ssh-config failed");
            const cfgDir = mkdtempSync(join(tmpdir(), "flatline-colima-"));
            const cfgPath = join(cfgDir, "ssh_config");
            writeFileSync(cfgPath, sshCfgProc.stdout ?? new Uint8Array());
            tempFiles.push(cfgDir);

            tunnel = Bun.spawn([
              "ssh",
              "-o",
              "ExitOnForwardFailure=yes",
              "-o",
              "BatchMode=yes",
              "-F",
              cfgPath,
              "-N",
              "-L",
              `127.0.0.1:${port}:127.0.0.1:${guestPort}`,
              "-L",
              `[::1]:${port}:127.0.0.1:${guestPort}`,
              "colima",
            ]);
            tunnelProcs.push(tunnel);
          }

          while (true) {
            try {
              await tryTcpConnect(port, 1_000);
              break;
            } catch (err) {
              if (performance.now() >= deadline || (tunnel && tunnel.exitCode !== null)) {
                throw err;
              }
              await Bun.sleep(100);
            }
          }
          return `postgres://postgres:${password}@localhost:${port}/postgres?sslmode=verify-full`;
        } catch {
          if (docker(["inspect", "-f", "{{.State.Running}}", container]) !== "true") {
            throw new Error("Disposable PostgreSQL server exited before startup");
          }
          await Bun.sleep(200);
        }
      }
      throw new Error("PostgreSQL did not become ready");
    };

    const recover = async (): Promise<string> => {
      await closeTunnels();
      docker(["kill", "--signal", "KILL", container]);
      docker(["start", container]);
      return connect();
    };

    const url = await connect();
    const version = sql("SHOW server_version");
    check(version.startsWith("18."), version);
    console.log("Isolated PostgreSQL", version);
    const ca = `${docker(["exec", container, "cat", "/tmp/root.crt"])}\n`;
    const other = `${docker(["exec", container, "cat", "/tmp/other.crt"])}\n`;

    return await fn({ url, sql, recover, ca, other });
  } finally {
    await closeTunnels();
    try {
      docker(["rm", "--force", "--volumes", container]);
    } catch {
      // Ignore cleanup failures if container already gone.
    }
  }
}

function checkpoint(path: string): [Record<string, any>, Array<Record<string, any>>] {
  const db = new Database(path, { readonly: true, safeIntegers: true });
  try {
    const rawRow = db
      .query("SELECT * FROM workflows WHERE workflow_id='rail/auditor'")
      .get() as Record<string, unknown>;
    check(rawRow, "missing rail/auditor workflow row");
    const row = normalizeRow(rawRow);
    const rawLog = db
      .query("SELECT * FROM audit_log WHERE workflow_id='rail/auditor' ORDER BY seq")
      .all() as Array<Record<string, unknown>>;
    const log = rawLog.map(normalizeRow);
    return [row, log];
  } finally {
    db.close();
  }
}

export async function exercise(
  sqliteBinary: string,
  pgBinary: string,
  directory: string,
  dbCtx: DatabaseContext,
): Promise<void> {
  const { url, sql, recover, ca, other } = dbCtx;

  await runBaseExercise(sqliteBinary, directory, {
    migration: async ({ start, kill, wait, get, drained }) => {
      // The harness already produced two releases and 3,000 completions.
      // Leave a third wave in flight with a proof prefix in the journal.
      await kill(BANK);
      for (const role of SOURCES) {
        await kill(role);
        await start(role, { limit: 3 * LIMIT });
      }
      await start(AUDITOR);
      await wait(
        "partial proof",
        AUDITOR,
        "/history",
        (r) => r.pending === WAVE && r.lifetime.received === 3 * WAVE,
      );
      await kill(AUDITOR);

      const source = join(directory, "auditor.db");
      const [row, log] = checkpoint(source);
      const book = JSON.parse(JSON.parse(row.state_json).payload);
      check(book.releases.length === 2 && book.cursors.length === 11, "missing SQLite history");
      const reviewSum = (book.reviews as Array<{ count: number }>).reduce(
        (acc, r) => acc + r.count,
        0,
      );
      check(reviewSum === WAVE, "no SQLite proof prefix");

      const pg = (target: string, certificate = ca, extra: Record<string, string> = {}) =>
        start(AUDITOR, {
          executable: pgBinary,
          overrides: {
            FLATLINE_AUDIT_DATABASE_URL: target,
            FLATLINE_AUDIT_CA: certificate,
            ...extra,
          },
        });

      const verifyTls = () => {
        // docker exec psql uses a Unix socket. Check the auditor's TCP sessions.
        const versions = sql(`
          SELECT DISTINCT CASE WHEN s.ssl THEN s.version ELSE 'plaintext' END
          FROM pg_stat_activity a JOIN pg_stat_ssl s USING(pid)
          WHERE a.datname=current_database() AND a.client_addr IS NOT NULL
        `)
          .split(/\r?\n/)
          .filter(Boolean);
        check(
          versions.length > 0 && versions.every((v) => v === "TLSv1.2" || v === "TLSv1.3"),
          ["unexpected TLS", versions],
        );
        console.log("Auditor transport confirmed by pg_stat_ssl", versions);
      };

      const waitExit = async (proc: ReturnType<typeof Bun.spawn>, timeoutMs = 15_000) => {
        return Promise.race([
          proc.exited,
          Bun.sleep(timeoutMs).then(() => {
            throw new Error("timed out waiting for auditor exit");
          }),
        ]);
      };

      // Even when import is authorised, the wrong self-signed certificate
      // must prevent the connection before the workflow schema is created.
      const wrong = await pg(url, other, { FLATLINE_AUDIT_IMPORT: "1" });
      check((await waitExit(wrong)) !== 0, "accepted an unrelated certificate");
      await kill(AUDITOR);
      check(sql("SELECT to_regclass('public.workflows')") === "", "wrote through an untrusted server");

      // Empty targets must not start from scratch or silently import SQLite.
      const unconfigured = await pg(url);
      check((await waitExit(unconfigured)) !== 0, "empty target accepted");
      await kill(AUDITOR);
      check(sql("SELECT count(*) FROM workflows") === "0", "created a blank workflow");

      await pg(url, ca, { FLATLINE_AUDIT_IMPORT: "1" });
      const partial = await wait<Record<string, any>>(
        "PostgreSQL import",
        AUDITOR,
        "/history",
        (r) => r.sampled_ms > book.sampled_ms,
      );
      for (const key of ["lifetime", "started_ms", "audit_started_ms"] as const) {
        check(canonical(partial[key]) === canonical(book[key]), `changed ${key} at import`);
      }
      check(partial.pending === WAVE && partial.gaps === 0, "lost pending proofs");
      verifyTls();
      await kill(AUDITOR);

      // A redeploy can restart the importer before its opt-in flag is removed.
      // The receipt must make that restart idempotent.
      await pg(url, ca, { FLATLINE_AUDIT_IMPORT: "1" });
      const replay = await wait<Record<string, any>>(
        "idempotent import",
        AUDITOR,
        "/history",
        (r) => r.sampled_ms > partial.sampled_ms,
      );
      check(
        canonical(replay.lifetime) === canonical(partial.lifetime) && replay.gaps === 0,
        "repeated import changed lifetime counters",
      );
      await kill(AUDITOR);

      // Compare every byte of the journal (including all 11 cursors, partial
      // proofs and retired intervals), plus every retained diagnostic row.
      const proof = parseJsonStrict(
        sql("SELECT row_to_json(p) FROM rail_auditor_import p WHERE workflow_id='rail/auditor'"),
      ) as Record<string, any>;
      check(proof.state_json === row.state_json, "imported journal differs");
      check(canonical(proof.diagnostics) === canonical(log), "retained audit log differs");
      check(
        toBigInt(proof.revision) === toBigInt(row.revision) + (1n << 63n),
        "import revision differs",
      );
      check(
        toBigInt(proof.last_seq) === toBigInt(log[log.length - 1]!.seq) + (1n << 63n),
        "import sequence differs",
      );
      check(canonical(checkpoint(source)) === canonical([row, log]), "migration changed the source");
      console.log(
        "Verified all SQLite cursors, releases, pending proofs and",
        log.length,
        "retained diagnostics at revision",
        proof.revision,
      );

      const snapshot = () =>
        parseJsonStrict(
          sql("SELECT row_to_json(w) FROM workflows w WHERE workflow_id='rail/auditor'"),
        ) as Record<string, any>;

      const before = snapshot();
      for (const key of [
        "workflow_id",
        "workflow_type",
        "dedupe_key",
        "schema_version",
        "created_at_ns",
        "definition_version",
        "request_identity",
        "closure",
      ] as const) {
        check(canonical(before[key]) === canonical(row[key]), `lost ${key}`);
      }
      check(toBigInt(before.revision) > toBigInt(row.revision), "no new PostgreSQL checkpoint");

      // Hide SQLite and its WAL from the restarted auditor.
      const rollback = join(directory, "rollback");
      mkdirSync(rollback);
      for (const name of readdirSync(directory)) {
        if (name.startsWith("auditor.db")) {
          renameSync(join(directory, name), join(rollback, name));
        }
      }

      const restartedUrl = await recover();
      check(
        canonical(snapshot()) === canonical(before),
        "PG crash lost the last acknowledged checkpoint",
      );
      await kill(ERP);
      await start(ERP, { sha: "c".repeat(40) });
      await start(BANK);
      await wait("drain without auditor", ERP, "/audit", (ledger) => ledger.completed === 3 * WAVE);
      await pg(restartedUrl);
      const final = await drained(3 * WAVE, partial.sampled_ms);
      check(final.releases.length === 3 && final.releases[0].verified === WAVE, final);
      check(final.lifetime.verified === partial.lifetime.verified + WAVE, final);
      const erpAudit = await get(ERP, "/audit");
      check(final.lifetime.recovered === erpAudit.recovered, final);
      verifyTls();
      await kill(AUDITOR);

      await pg(restartedUrl);
      const reopened = await drained(3 * WAVE, final.sampled_ms);
      for (const key of ["lifetime", "releases", "started_ms", "audit_started_ms"] as const) {
        check(canonical(reopened[key]) === canonical(final[key]), `changed ${key} on restart`);
      }
      await kill(AUDITOR);

      // Model a missing workflow after a partial restore. A migration
      // receipt alone cannot authorise creating a fresh checkpoint.
      sql(
        "UPDATE workflows SET workflow_id='hidden', dedupe_key='hidden' WHERE workflow_id='rail/auditor'",
      );
      const broken = await pg(restartedUrl);
      check((await waitExit(broken)) !== 0, "accepted a missing checkpoint");
      await kill(AUDITOR);
      check(
        sql("SELECT count(*) FROM workflows WHERE workflow_id='rail/auditor'") === "0",
        "silently recreated a missing checkpoint",
      );
      check(!existsSync(source), "auditor silently re-created SQLite");
      console.log("PostgreSQL recovery and three-release replay passed", reopened.lifetime);
    },
  });
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv.includes("-h") || argv.includes("--help")) {
    console.log("usage: bun test-rail-pg-auditor.ts <sqlite_binary> <pg_binary> [--colima]");
    process.exit(0);
  }
  const positional: string[] = [];
  let colima = false;
  for (const arg of argv) {
    if (arg === "--colima") {
      colima = true;
    } else if (arg.startsWith("-")) {
      console.error(`error: unrecognized argument: ${arg}`);
      process.exit(2);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length !== 2) {
    console.error("error: expected <sqlite_binary> <pg_binary>");
    process.exit(2);
  }
  const sqliteBinary = realpathSync(positional[0]!);
  const pgBinary = realpathSync(positional[1]!);
  const tmp = mkdtempSync(join(tmpdir(), "flatline-rail-pg-"));
  try {
    await withDatabase(colima, (dbCtx) => exercise(sqliteBinary, pgBinary, tmp, dbCtx));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
