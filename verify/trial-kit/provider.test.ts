/** Exercise the provider in fresh processes without touching an application. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PROVIDER = join(import.meta.dir, "provider.ts");

function invokeSync(directory: string, args: string[], expectedCode = 0): any {
  const proc = Bun.spawnSync([process.execPath, PROVIDER, directory, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    timeout: 15_000,
  });
  const stderr = new TextDecoder().decode(proc.stderr ?? new Uint8Array());
  const stdout = new TextDecoder().decode(proc.stdout ?? new Uint8Array());
  expect(proc.exitCode, stderr).toBe(expectedCode);
  return stdout ? JSON.parse(stdout) : null;
}

async function invokeAsync(directory: string, args: string[], expectedCode = 0): Promise<any> {
  const proc = Bun.spawn([process.execPath, PROVIDER, directory, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  expect(exitCode, stderr).toBe(expectedCode);
  return stdout ? JSON.parse(stdout) : null;
}

describe("Provider", () => {
  let root = "";
  let directory = "";

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "flatline-provider-"));
    directory = join(root, "ledger");
    invokeSync(directory, ["init"]);
  });

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });

  test("lost reply and conflict", () => {
    for (const kind of ["fulfil", "publish"] as const) {
      const request = ["issue", kind, "sample"];
      expect(invokeSync(directory, [...request, "old", "1", "12", "--lose-reply"], 75)).toBeNull();
      const first = invokeSync(directory, ["ledger"]);
      expect(first).toEqual(invokeSync(directory, ["ledger"]));
      expect(first.requests.at(-1).lost).toBe(1);
      const reply = invokeSync(directory, [...request, "other", "2", "12"]);
      expect(reply).toEqual({
        result: "duplicate",
        receipt: first.effects.at(-1).receipt,
      });
      expect(invokeSync(directory, [...request, "new", "3", "13"], 2).receipt).toBeNull();
      expect(first.effects).toEqual(invokeSync(directory, ["ledger"]).effects);
    }
    const saved = invokeSync(directory, ["ledger"]);
    expect([saved.effects.length, saved.requests.length]).toEqual([2, 6]);
    invokeSync(directory, ["init"], 1);
    expect(saved).toEqual(invokeSync(directory, ["ledger"]));
  });

  test("racing requests", async () => {
    const replies = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        invokeAsync(directory, ["issue", "publish", "draft", String(i), "1", "7"]),
      ),
    );
    expect(replies.filter((r) => r.result === "accepted").length).toBe(1);
    expect([...new Set(replies.map((r) => r.receipt))]).toEqual([1]);
    const saved = invokeSync(directory, ["ledger"]);
    expect([saved.effects.length, saved.requests.length]).toEqual([1, 8]);
  });
});
