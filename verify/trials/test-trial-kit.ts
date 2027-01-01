#!/usr/bin/env bun
/** Rebuild locally, then exercise public recovery APIs in two clean applications. */
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative, sep } from "node:path";

import { withPostgres } from "../operations/_trial.ts";
import { build, KIT, sha } from "./build-trial-kit.ts";
import { extractZip } from "./trial-capture.ts";
import { canonical } from "./trial-history.ts";

const HERE = import.meta.dir;
const PROFILES = new Set([
  "flatline.state",
  "flatline.workflow",
  "flatline.store.sqlite",
  "flatline.store.pg",
  "flatline.runner",
]);

function require(ok: unknown, detail: unknown): asserts ok {
  if (!ok) {
    throw new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
  }
}

function run(work: string, args: string[], extra: Record<string, string> = {}): string {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (
      v !== undefined &&
      !k.startsWith("FLATLINE_TRIAL_") &&
      !k.startsWith("PG") &&
      k !== "FLATLINE_PG_URL" &&
      k !== "DATABASE_URL" &&
      k !== "FLATLINE_SQLITE_PATH" &&
      k !== "BLOOD_TEST_VM"
    ) {
      env[k] = v;
    }
  }
  env.BLOOD_NO_VERDICT_CACHE = "1";
  Object.assign(env, extra);

  const proc = Bun.spawnSync(args, {
    cwd: work,
    env,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 600_000,
  });
  const stdout = new TextDecoder().decode(proc.stdout ?? new Uint8Array());
  const stderr = new TextDecoder().decode(proc.stderr ?? new Uint8Array());
  if (proc.exitCode !== 0) {
    throw new Error(
      JSON.stringify([args.slice(0, 4), proc.exitCode, stderr.slice(-500), stdout.slice(-1800)]),
    );
  }
  return stdout;
}

function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) visit(full);
      else if (st.isFile()) out[relative(root, full).split(sep).join("/")] = sha(full);
    }
  };
  visit(root);
  return out;
}

export function verifyKit(kit: string, info: Record<string, any>): void {
  const files = snapshot(kit);
  const manifestHash = files["manifest.json"];
  delete files["manifest.json"];
  require(manifestHash === info.manifest_sha256, "manifest changed");
  const manifest = JSON.parse(readFileSync(join(kit, "manifest.json"), "utf8"));
  require(
    canonical(manifest.files) === canonical(files) && Object.keys(files).length === info.files,
    "kit contents changed",
  );
  require(manifest.tag === null && manifest.consumer_profiles.length === 6, "kit profiles");
  require(files["package.lock"] === info.kit_lock_sha256, "wrong lock");
}

function runBloodTest(
  folder: string,
  target: string,
  names: Set<string>,
  args: string[] = [],
  env: Record<string, string> = {},
): Record<string, any> {
  const r = JSON.parse(
    run(folder, ["blood", "--frozen", "--json", "test", "--engine", "native", ...args, target], env),
  );
  require(
    r.ok &&
      r.picked === r.executed &&
      r.executed === r.passed &&
      r.passed === names.size &&
      !(r.failed || r.cached || r.skipped || r.omitted || r.refused),
    target,
  );
  const observedNames = new Set(r.choices.map((row: any) => row.name));
  require(
    observedNames.size === names.size && [...names].every((n) => observedNames.has(n)),
    "unexpected tests",
  );
  for (const row of r.choices) {
    const obs = row.observation;
    require(obs.engine === "native" && obs.stop === "Complete" && obs.ran === 1, row.name);
  }
  return {
    evaluated: r.evaluated,
    compiler_hash: r.compiler_hash,
    passed: r.passed,
    cached: r.cached,
  };
}

export function recovery(
  work: string,
  store: "sqlite" | "pg",
  database: string,
): Record<string, any> {
  /** Run each checkpoint in a new process. Withhold the ledger until both refusals. */
  const provider = join(work, "kit", KIT, "provider.ts");
  const ledger = join(work, `${store}-ledger`);
  run(work, [process.execPath, provider, ledger, "init"]);
  const env: Record<string, string> = { FLATLINE_TRIAL_DATABASE: database };
  const [selection, label] =
    store === "pg" ? ["--tag", "PostgreSQL"] : ["--skip-tag", "file SQLite"];
  const name = `trial.consumer ${label} retains the reviewed attempt`;

  const reports: Record<string, Record<string, any>> = {};
  let expected: Record<string, any> | null = null;
  let observed: Record<string, any> | null = null;

  for (const phase of ["dispatch", "restart", "duplicate", "confirm", "reopen", "inspect"] as const) {
    const phaseEnv: Record<string, string> = { ...env, FLATLINE_TRIAL_PHASE: phase };
    if (phase === "dispatch") {
      phaseEnv.FLATLINE_TRIAL_BUN = process.execPath;
      phaseEnv.FLATLINE_TRIAL_PROVIDER = provider;
      phaseEnv.FLATLINE_TRIAL_LEDGER = ledger;
    }
    reports[phase] = runBloodTest(
      join(work, "trial"),
      "recovery_tests.blood",
      new Set([name]),
      [selection, "pg"],
      phaseEnv,
    );
    observed = JSON.parse(run(work, [process.execPath, provider, ledger, "ledger"]));
    require(
      observed!.requests.length === 1 && observed!.effects.length === 1,
      `${store} ${phase}: expected one provider request and effect`,
    );
    const request = observed!.requests[0];
    if (phase === "dispatch") {
      const effect = { kind: "publish", operation: "record-31", value: 7, receipt: 1 };
      expected = {
        effects: [effect],
        requests: [
          {
            ...effect,
            seq: 1,
            command: request.command,
            attempt: 1,
            result: "accepted",
            lost: 1,
          },
        ],
      };
    }
    require(
      canonical(observed) === canonical(expected),
      `${store} ${phase}: changed provider evidence`,
    );
    if (phase === "duplicate") {
      env.FLATLINE_TRIAL_COMMAND = request.command;
      env.FLATLINE_TRIAL_RECEIPT = String(request.receipt);
    }
  }

  const first = reports.dispatch!;
  require(
    Object.values(reports).every((r) => canonical(r) === canonical(first)),
    "checkpoint source or verdict changed",
  );
  return {
    evaluated: first.evaluated,
    compiler_hash: first.compiler_hash,
    passed: Object.values(reports).reduce((sum, r) => sum + Number(r.passed), 0),
    cached: Object.values(reports).reduce((sum, r) => sum + Number(r.cached), 0),
    phases: Object.keys(reports),
    ledger: observed,
  };
}

export async function consumer(
  work: string,
  archivePath: string,
  info: Record<string, any>,
  port: number,
): Promise<Record<string, any>> {
  const kit = join(work, "kit");
  // Only unpack the just-built archive. No external archives are accepted.
  extractZip(archivePath, kit);
  verifyKit(kit, info);
  run(kit, [
    process.execPath,
    "test",
    `${KIT}/provider.test.ts`,
    `${KIT}/review.test.ts`,
  ]);
  run(kit, [process.execPath, "test", "verify/trials/trial-history.test.ts"]);
  run(kit, [process.execPath, "verify/trials/trial-capture.ts", "--help"]);
  run(kit, ["blood", "--frozen", "check"]);

  const result: Record<string, any> = {
    handbook: runBloodTest(
      kit,
      "packages/workflow/tests/handbook_tests.blood",
      new Set([
        "flatline.workflow.one tool call for two approvals",
        "flatline.workflow.lost tool reply requires a verified receipt",
      ]),
    ),
  };

  run(work, ["blood", "new", "trial", "--lib"]);
  const app = join(work, "trial");
  const manifestPath = join(app, "package.blood");
  // Install exactly the fields the trial instructions tell an author to use.
  const guide = readFileSync(join(kit, KIT, "README.md"), "utf8");
  const fields = guide.split("```blood\n")[1]!.split("```")[0]!;
  const initial = readFileSync(manifestPath, "utf8").trimEnd();
  require(initial.endsWith("}"), "unexpected generated package");
  writeFileSync(manifestPath, `${initial.slice(0, -1)}${fields}}\n`, "utf8");

  const before = snapshot(app);
  const initArgs = [
    process.execPath,
    join(kit, "tools/agents/install.ts"),
    "init",
    "--project",
    app,
    "--profile",
    "sqlite,runner,pg",
    "--json",
  ];
  const preview = JSON.parse(run(work, [...initArgs, "--dry-run"]));
  require(
    canonical(snapshot(app)) === canonical(before) && preview.planned_files > 0 && preview.checked,
    "unsafe preview",
  );
  const installed = JSON.parse(run(work, initArgs));
  const installedPkgs = new Set<string>(installed.packages);
  require(
    installed.checked &&
      installed.smoke_tests === 1 &&
      installedPkgs.size === PROFILES.size &&
      [...PROFILES].every((p) => installedPkgs.has(p)) &&
      installed.files_changed === preview.planned_files,
    "incomplete installation",
  );
  result.lock_sha256 = sha(join(app, "package.lock"));
  require(result.lock_sha256 === info.kit_lock_sha256, "fresh project lock differs from kit");

  copyFileSync(join(HERE, "trial_consumer.blood.in"), join(app, "recovery_tests.blood"));
  run(app, ["blood", "--frozen", "check"]);
  require(JSON.parse(run(app, ["blood", "--frozen", "--json", "lint"])).count === 0, "consumer lint");

  result.sqlite = recovery(work, "sqlite", join(work, "trial.db"));
  result.pg = await withPostgres(port, (url) => recovery(work, "pg", url));
  require(
    canonical(result.sqlite) === canonical(result.pg),
    "different consumer sources or counts",
  );
  verifyKit(kit, info);
  return result;
}

export async function exercise(port: number): Promise<void> {
  run(HERE, [process.execPath, "test", join(HERE, "trial-capture.test.ts")]);
  const root = mkdtempSync(join(tmpdir(), "flatline-trial-kit-exercise-"));
  try {
    const first = join(root, "one.zip");
    const second = join(root, "two.zip");
    const info = build(first);
    const secondInfo = build(second);
    require(
      canonical(secondInfo) === canonical(info) &&
        Buffer.compare(readFileSync(first), readFileSync(second)) === 0,
      "unstable archive",
    );
    console.log(canonical(info));

    const runs: Array<Record<string, any>> = [];
    for (const archivePath of [first, second]) {
      const work = join(root, basename(archivePath, ".zip"));
      mkdirSync(work);
      const res = await consumer(work, archivePath, info, port);
      runs.push(res);
      console.log(canonical(res));
    }
    require(canonical(runs[0]) === canonical(runs[1]), "clean applications differ");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv.includes("-h") || argv.includes("--help")) {
    console.log("usage: bun test-trial-kit.ts --pg-port <port>");
    process.exit(0);
  }
  let pgPort: number | null = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--pg-port") {
      pgPort = Number.parseInt(argv[++i] ?? "", 10);
    } else {
      console.error(`error: unrecognized argument: ${argv[i]}`);
      process.exit(2);
    }
  }
  if (pgPort === null || !Number.isInteger(pgPort) || pgPort < 1 || pgPort > 65535) {
    console.error("error: --pg-port is required (local disposable PostgreSQL 16 only)");
    process.exit(2);
  }
  try {
    await exercise(pgPort);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
