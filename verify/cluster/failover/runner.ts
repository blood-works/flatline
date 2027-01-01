/** Writer build, Docker/Colima disposable PG16 lifecycle, and case runner for FL-37. */
import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { ROOT, sha256Hex } from "../cluster-harness.ts";
import { exercise } from "./scenarios.ts";
import { assertEq, CASES, type FailoverCase } from "./types.ts";
import { challenge, verify } from "./verify.ts";

export function build(dest: string): string {
  for (const name of ["workspace.blood", "package.lock", "blood-lint.json"]) {
    copyFileSync(join(ROOT, name), join(dest, name));
  }
  for (const name of ["packages", "apps/cli", "apps/bench", "apps/dev-cli", "apps/sim"]) {
    cpSync(join(ROOT, name), join(dest, name), { recursive: true });
  }
  const demo = join(dest, "apps/demo");
  mkdirSync(demo, { recursive: true });
  copyFileSync(join(ROOT, "apps/demo/package.blood"), join(demo, "package.blood"));
  copyFileSync(resolve(import.meta.dir, "../failover.blood.in"), join(demo, "main.blood"));

  // Same test clock switch as fault_expiry.install_boundary_clock. Never
  // change server time, network configuration or the checkout's adapter.
  const pg = join(dest, "packages/stores/pg/store.blood");
  const src = readFileSync(pg, "utf8");
  const sw = "priv injected_clock: bool = false";
  assertEq(src.split(sw).length - 1 === 1, "missing injected_clock switch");
  writeFileSync(pg, src.replace(sw, "priv injected_clock: bool = true"));

  for (const command of ["check", "lint"] as const) {
    const run = Bun.spawnSync(["blood", "--frozen", "--json", command, "apps/demo/main.blood"], {
      cwd: dest,
      stdout: "pipe",
      stderr: "pipe",
    });
    const result = JSON.parse(run.stdout.toString("utf8"));
    if (run.exitCode !== 0 || result.ok === false || (result.count ?? 0) > 0) {
      throw new Error(JSON.stringify(result.diagnostics ?? result));
    }
    console.log(command, result.evaluated);
  }
  const binary = join(dest, "writer");
  const built = Bun.spawnSync(
    ["blood", "--frozen", "build", "flatline.example.demo.main", "-o", binary],
    { cwd: dest, stdout: "pipe", stderr: "pipe" },
  );
  if (built.exitCode !== 0) {
    throw new Error(`blood build failed: ${built.stderr.toString()}`);
  }
  console.log("writer", sha256Hex(readFileSync(binary)));
  return binary;
}

async function freeLoopbackPort(): Promise<number> {
  return await new Promise<number>((resolvePort, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      server.close((err) => (err ? reject(err) : resolvePort(port)));
    });
    server.on("error", reject);
  });
}

/** One cached image, a fresh local container and a database per case. */
export async function withPostgresDocker<T>(
  socketPath: string,
  colima: boolean,
  fn: (database: (caseName: FailoverCase) => string) => Promise<T>,
): Promise<T> {
  const resolved = realpathSync(socketPath);
  if (!lstatSync(resolved).isSocket()) {
    throw new Error("Docker requires a local Unix socket");
  }
  const name = `fl37-${randomBytes(6).toString("hex")}`;
  const password = randomBytes(16).toString("hex");
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.startsWith("DOCKER_") && !k.startsWith("PG")) {
      env[k] = v;
    }
  }
  const docker = (...args: string[]): string => {
    const proc = Bun.spawnSync(["docker", "--host", `unix://${resolved}`, ...args], {
      env,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 45_000,
    });
    if (proc.exitCode !== 0) {
      throw new Error(`docker ${args.join(" ")} failed: ${proc.stderr.toString()}`);
    }
    return proc.stdout.toString("utf8").trim();
  };

  const container = docker(
    "run",
    "--pull=never",
    "--rm",
    "-d",
    "--name",
    name,
    "-p",
    "127.0.0.1::5432",
    "-e",
    `POSTGRES_PASSWORD=${password}`,
    "postgres:16",
  );
  let tunnel: ReturnType<typeof Bun.spawn> | null = null;
  let sshConfigDir: string | null = null;
  const prevPgPass = process.env.PGPASSWORD;
  try {
    const portLine = docker("port", container, "5432/tcp");
    const [host, rawPort] = portLine.split(":");
    let port = rawPort;
    assertEq(host === "127.0.0.1" && /^\d+$/.test(port), `unexpected docker port: ${portLine}`);
    if (colima) {
      assertEq(
        resolved === realpathSync(join(homedir(), ".colima/default/docker.sock")),
        "colima socket mismatch",
      );
      const local = await freeLoopbackPort();
      sshConfigDir = mkdtempSync(join(tmpdir(), "fl37-ssh-"));
      const cfgPath = join(sshConfigDir, "ssh-config");
      const sshCfg = Bun.spawnSync(["colima", "ssh-config"], { stdout: "pipe", stderr: "pipe" });
      if (sshCfg.exitCode !== 0) {
        throw new Error(`colima ssh-config failed: ${sshCfg.stderr.toString()}`);
      }
      writeFileSync(cfgPath, sshCfg.stdout);
      tunnel = Bun.spawn(
        [
          "ssh",
          "-S",
          "none",
          "-o",
          "ControlMaster=no",
          "-o",
          "ControlPersist=no",
          "-F",
          cfgPath,
          "-o",
          "BatchMode=yes",
          "-o",
          "ExitOnForwardFailure=yes",
          "-N",
          "-L",
          `${host}:${local}:${host}:${port}`,
          "colima",
        ],
        { stdout: "ignore", stderr: "ignore" },
      );
      port = String(local);
      await Bun.sleep(500);
    }

    let readyOut = "";
    let lastErr = "";
    let connected = false;
    for (let i = 0; i < 30; i++) {
      if (tunnel && tunnel.exitCode !== null) {
        throw new Error("Colima port unavailable");
      }
      const ready = Bun.spawnSync(
        [
          "psql",
          "-XAtqw",
          "-h",
          host,
          "-p",
          port,
          "-U",
          "postgres",
          "-d",
          "postgres",
          "-c",
          "SHOW server_version",
        ],
        {
          env: { ...env, PGPASSWORD: password, PGSSLMODE: "disable" },
          stdout: "pipe",
          stderr: "pipe",
          timeout: 5_000,
        },
      );
      if (ready.exitCode === 0) {
        readyOut = ready.stdout.toString("utf8").trim();
        connected = true;
        break;
      }
      lastErr = ready.stderr.toString("utf8");
      await Bun.sleep(500);
    }
    if (!connected) {
      throw new Error(`PostgreSQL startup timed out: ${lastErr}`);
    }

    const sql = (statement: string): string =>
      docker(
        "exec",
        container,
        "psql",
        "-XAtq",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        "postgres",
        "-c",
        statement,
      );

    const version = sql("SHOW server_version");
    assertEq(version.startsWith("16.") && readyOut === version, version);
    console.log("local", name, version);

    const database = (caseName: FailoverCase): string => {
      assertEq((CASES as readonly string[]).includes(caseName), "invalid case");
      const db = `fl37_${caseName}`;
      sql(`CREATE DATABASE ${db}`);
      return `postgres://postgres:${password}@127.0.0.1:${port}/${db}?sslmode=disable`;
    };

    process.env.PGPASSWORD = password;
    return await fn(database);
  } finally {
    if (prevPgPass === undefined) delete process.env.PGPASSWORD;
    else process.env.PGPASSWORD = prevPgPass;
    try {
      if (tunnel) {
        tunnel.kill("SIGTERM");
        await tunnel.exited;
      }
    } finally {
      if (sshConfigDir) rmSync(sshConfigDir, { recursive: true, force: true });
      docker("stop", "-t", "5", container);
    }
  }
}

export async function runCases(
  binary: string,
  folder: string | null,
  database?: (caseName: FailoverCase) => string,
): Promise<void> {
  const store = database ? "pg" : "sqlite";
  for (const caseName of CASES) {
    const events = await exercise(binary, caseName, database ? database(caseName) : null);
    if (folder) {
      writeFileSync(join(folder, `${store}-${caseName}.json`), JSON.stringify(events, null, 2), {
        flag: "wx",
      });
    }
    const report = verify(caseName, events);
    const faults = challenge(caseName, events);
    console.log(JSON.stringify({ store, case: caseName, ...report, rejected: faults }));
  }
}

export function sqliteVersion(): string {
  const db = new Database(":memory:");
  try {
    return String((db.query("SELECT sqlite_version() AS v").get() as { v: string }).v);
  } finally {
    db.close();
  }
}
