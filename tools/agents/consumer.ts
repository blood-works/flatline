#!/usr/bin/env bun
/** Exercise the portable skill without maintainer instructions or demo fixtures. */
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(realpathSync(fileURLToPath(import.meta.url))), "..", "..");

function prepare(dest: string): void {
  mkdirSync(join(dest, "dispatch"), { recursive: true });
  writeFileSync(
    join(dest, "workspace.blood"),
    `Workspace {
    members: ["state", "workflow", "dispatch"]
    toolchain: "0.0.28"
}
`,
    "utf8",
  );
  for (const member of ["state", "workflow"]) {
    cpSync(join(ROOT, "packages", member), join(dest, member), {
      recursive: true,
      filter: (src) => !basename(src).endsWith("_tests.blood"),
    });
  }
  for (const skill of ["blood", "flatline"]) {
    cpSync(join(ROOT, ".agents/skills", skill), join(dest, ".agents/skills", skill), {
      recursive: true,
    });
  }
  // Retain the original locked package receipts' identifiers. No network or relock.
  const lockText = readFileSync(join(ROOT, "package.lock"), "utf8");
  const deps = lockText.match(/    LockedDep \{\n      name: "(?:schedule|verify)"[\s\S]*?\n    \}\n/g) ?? [];
  if (deps.length !== 2) {
    throw new Error("Review consumer dependency closure");
  }
  writeFileSync(join(dest, "package.lock"), "Lock {\n  deps: [\n" + deps.join("") + "  ]\n}\n", "utf8");
  writeFileSync(
    join(dest, "dispatch/package.blood"),
    `Package {
    name: "dispatch"
    version: "0.1.1"
    caps: []
    deps: [
        Dep { name: "flatline.state", source: .Path { path: "../state" } }
    ]
}
`,
    "utf8",
  );
  writeFileSync(join(dest, "dispatch/decision.blood"), "namespace dispatch\n", "utf8");
  writeFileSync(
    join(dest, "assignment.md"),
    `Implement a pure dispatch approval machine in dispatch/decision.blood
and add tests in dispatch/decision_tests.blood. Use Flatline's public API.
Expose Dispatch {}, Phase { Draft, Waiting, Sent }, Event { Approve, Receipt },
and Command { Send }. Start in Draft. Only the first approval emits Send and
moves to Waiting. Receipt while Waiting completes quietly. Ignore repeated
approvals and duplicate receipts. Reject a premature receipt. Preserve state
and emit no commands for ignored or rejected events. Support run_events and
enumerate only the two state-changing events from their respective states.
Use the local Blood and Flatline skills. No edits outside dispatch/.
`,
    "utf8",
  );
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv.length === 0) {
    const dest = mkdtempSync(join(tmpdir(), "flatline-consumer-"));
    prepare(dest);
    console.log(dest);
  } else {
    const folder = mkdtempSync(join(tmpdir(), "flatline-consumer-check-"));
    try {
      prepare(folder);
      const candidate =
        argv[0] === "--check"
          ? join(ROOT, "tools/agents/dispatch.blood.in")
          : join(argv[0]!, "dispatch/decision.blood");
      copyFileSync(candidate, join(folder, "dispatch/decision.blood"));
      copyFileSync(
        join(ROOT, "tools/agents/acceptance.blood.in"),
        join(folder, "dispatch/acceptance_tests.blood"),
      );
      for (const engine of ["native", "vm"] as const) {
        const cmd = [
          "blood",
          "--frozen",
          "--json",
          "test",
          "--engine",
          engine,
          "dispatch/acceptance_tests.blood",
        ];
        const result = Bun.spawnSync(cmd, {
          cwd: folder,
          env: { ...process.env, BLOOD_NO_VERDICT_CACHE: "1" },
          stdout: "pipe",
          stderr: "inherit",
          timeout: 180_000,
        });
        const stdout = new TextDecoder().decode(result.stdout ?? new Uint8Array());
        const data = JSON.parse(stdout) as {
          ok: boolean;
          passed: number;
          executed: number;
          cached: number;
          skipped: number;
          refused: number;
        };
        if (
          result.exitCode !== 0 ||
          !data.ok ||
          data.passed !== 2 ||
          data.executed !== 2 ||
          data.cached ||
          data.skipped ||
          data.refused
        ) {
          throw new Error(JSON.stringify(data));
        }
        console.log(`${engine} passed both consumer acceptance tests`);
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }
}
