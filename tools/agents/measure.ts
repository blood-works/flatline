#!/usr/bin/env bun
/** Benchmark only. Forward arguments to Blood unchanged and record compact evidence. */
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, writeSync } from "node:fs";

const args = process.argv.slice(2);
const session = JSON.parse(readFileSync("assignment.json", "utf8")) as { file: string };
const digest = createHash("sha256").update(readFileSync(session.file)).digest("hex");
const start = Date.now() / 1000;

const env: Record<string, string | undefined> = { ...process.env, BLOOD_NO_VERDICT_CACHE: "1" };
for (const key of ["FLATLINE_PG_URL", "FLATLINE_SQLITE_PATH", "DATABASE_URL"]) {
  delete env[key];
}

const result = Bun.spawnSync(["blood", ...args], {
  env,
  stdout: "pipe",
  stderr: "pipe",
});

const stdoutBytes = result.stdout ?? new Uint8Array();
const stderrBytes = result.stderr ?? new Uint8Array();
const exitCode = result.exitCode ?? 1;

const event: Record<string, unknown> = {
  args,
  source: digest,
  start,
  seconds: Math.round((Date.now() / 1000 - start) * 1000) / 1000,
  exit: exitCode,
  output_bytes: stdoutBytes.byteLength + stderrBytes.byteLength,
};

try {
  const reply = JSON.parse(new TextDecoder().decode(stdoutBytes)) as Record<string, unknown>;
  if (reply && typeof reply === "object" && !Array.isArray(reply)) {
    for (const key of ["ok", "picked", "executed", "cached", "passed", "failed", "skipped", "refused"]) {
      const value = reply[key];
      if (typeof value === "boolean" || (typeof value === "number" && Number.isInteger(value))) {
        event[key] = value;
      }
    }
  }
} catch {
  // Non-JSON stdout is allowed for non-JSON Blood invocations.
}

appendFileSync("measurements.jsonl", JSON.stringify(event) + "\n", "utf8");
if (stdoutBytes.byteLength > 0) writeSync(1, stdoutBytes);
if (stderrBytes.byteLength > 0) writeSync(2, stderrBytes);
process.exit(exitCode);
