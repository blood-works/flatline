#!/usr/bin/env bun
/** Check a packaged developer CLI in a fresh apps/ + packages/ consumer workspace. */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

function assert(cond: unknown, ...details: unknown[]): asserts cond {
  if (!cond) {
    const extra = details.map((d) => (typeof d === "string" ? d : JSON.stringify(d))).join(" | ");
    throw new Error(extra ? `Assertion failed: ${extra}` : "Assertion failed");
  }
}

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function snapshot(folder: string): Record<string, Buffer> {
  const result: Record<string, Buffer> = {};
  for (const file of walkFiles(folder)) {
    result[relative(folder, file)] = readFileSync(file);
  }
  return result;
}

function snapshotsEqual(a: Record<string, Buffer>, b: Record<string, Buffer>): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((k) => {
    const valB = b[k];
    return valB !== undefined && Buffer.compare(a[k]!, valB) === 0;
  });
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

const app = resolve(dirname(realpathSync(fileURLToPath(import.meta.url))), "..");
const repoRoot = resolve(app, "..", "..");
const binaryArg = process.argv[2];
assert(binaryArg, "Usage: bun apps/dev-cli/tests/project.ts <path-to-flatline-dev-bin>");
const binary = resolve(binaryArg);

const tmp = mkdtempSync(join(tmpdir(), "flatline-dev-project-"));
try {
  const root = realpathSync(tmp);
  const workspace = join(root, "workspace");
  const client = join(workspace, "apps/checkout");
  const sibling = join(workspace, "packages/stock");
  const pkgDir = join(root, "CLI package");
  const env: Record<string, string | undefined> = {
    ...process.env,
    FLATLINE_NO_UPDATE: "1",
    CODEX_HOME: join(root, "codex"),
    FLATLINE_CONFIG_DIR: join(root, "config"),
    BLOOD_NO_VERDICT_CACHE: "1",
  };

  function run(args: string[], cwd = root): string {
    const proc = Bun.spawnSync(args, {
      cwd,
      env,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 300_000,
    });
    const stdout = new TextDecoder().decode(proc.stdout ?? new Uint8Array());
    const stderr = new TextDecoder().decode(proc.stderr ?? new Uint8Array());
    assert(proc.exitCode === 0, args, stderr.slice(0, 1200), stdout.slice(0, 400));
    return stdout;
  }

  run(["sh", join(app, "scripts/package.sh"), pkgDir, binary]);
  const cli = join(pkgDir, "flatline");

  for (const folder of [client, sibling]) {
    mkdirSync(dirname(folder), { recursive: true });
    run(["blood", "new", folder.split(sep).pop()!], dirname(folder));
  }
  writeFileSync(
    join(workspace, "workspace.blood"),
    'Workspace { members: ["apps/checkout", "packages/stock"] }\n',
    "utf8",
  );

  const before = snapshot(workspace);
  const instructions = before["apps/checkout/AGENTS.md"];
  const original = snapshot(sibling);

  const result = JSON.parse(
    run([cli, "--json", "recommend", "--in-memory", "repeated events in a wizard"]),
  ) as { packages: string[]; examples: Array<{ test_args: string[] }> };
  assert(
    JSON.stringify(result.packages) === JSON.stringify(["flatline.state"]) &&
      result.examples.length > 0,
  );
  for (const example of result.examples) {
    const path = example.test_args[3]!;
    const firstPart = path.split(/[\\/]/)[0];
    assert(
      (firstPart === "apps" || firstPart === "packages") && isFile(join(repoRoot, path)),
      path,
    );
  }
  assert(
    (JSON.parse(run([cli, "--json", "recommend", "convert Celsius to Fahrenheit"])) as { approach: string })
      .approach === "none",
  );

  const initCmd = [cli, "--json", "init", "--project", client, "--profile", "sqlite,patterns,runner,pg"];
  const preview = JSON.parse(run([...initCmd, "--dry-run"])) as {
    checked: boolean;
    planned_files: number;
  };
  assert(preview.checked && preview.planned_files > 0 && snapshotsEqual(snapshot(workspace), before));

  const installed = JSON.parse(run(initCmd)) as { smoke_tests: number; files_changed: number };
  assert(installed.smoke_tests === 1 && installed.files_changed === preview.planned_files);
  assert(readFileSync(join(client, "package.blood"), "utf8").includes("../../vendor/flatline/state"));
  const vendoredManifests = walkFiles(join(workspace, "vendor/flatline")).filter((p) =>
    p.endsWith(`${sep}package.blood`),
  );
  assert(vendoredManifests.length === 6, `Expected 6 vendored manifests, got ${vendoredManifests.length}`);

  const clientAfter = snapshot(client);
  const afterInstructions = clientAfter["AGENTS.md"];
  assert(snapshotsEqual(snapshot(sibling), original));
  assert(
    instructions === undefined
      ? afterInstructions === undefined
      : afterInstructions !== undefined && Buffer.compare(afterInstructions, instructions) === 0,
  );
  assert(!existsSync(join(workspace, "AGENTS.md")));
  assert(isFile(join(workspace, ".agents/skills/flatline/SKILL.md")));
  assert((JSON.parse(run(initCmd)) as { files_changed: number }).files_changed === 0);

  run(["blood", "--frozen", "check"], workspace);
  console.log(
    "Verified packaged recommendations, preview, six profiles, sibling preservation and repeat installation.",
  );
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
