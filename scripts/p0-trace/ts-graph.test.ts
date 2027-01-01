import { describe, expect, test } from "bun:test";

import { normalizeTsAssert, tsWitnesses } from "./ts-graph.ts";
import type { SourceReader } from "./types.ts";

function dedent(src: string): string {
  const lines = src.replace(/^\n/, "").split("\n");
  const indents = lines.filter((l) => l.trim().length > 0).map((l) => l.match(/^ */)![0].length);
  const min = indents.length > 0 ? Math.min(...indents) : 0;
  return lines.map((l) => l.slice(min)).join("\n");
}

function memoryReader(files: Record<string, string>): SourceReader {
  const normalized = Object.fromEntries(
    Object.entries(files).map(([path, content]) => [path, dedent(content)]),
  );
  return (source: string) => {
    if (!Object.prototype.hasOwnProperty.call(normalized, source)) {
      throw new Error(`Unexpected source read: ${source}`);
    }
    return normalized[source];
  };
}

describe("tsWitnesses cross-file static relative ES import reachability", () => {
  test("finds assertion in statically imported helper, namespace call, and loop-var call", () => {
    const read = memoryReader({
      "verify/faults/entry.ts": `
        import type { IgnoredType } from "./sub/type_only.ts";
        import { checkOrder as verifyOrder, stepA } from "./sub/helper.ts";
        import * as probes from "./sub/probes.ts";
        export function run(x: IgnoredType): void {
          verifyOrder(x);
          probes.checkProbe(x);
          for (const fn of [stepA, probes.stepB]) { fn(x); }
        }
      `,
      "verify/faults/sub/helper.ts": `
        export function checkOrder(x: any): void { assert(x.status === "ok"); }
        export function stepA(x: any): void { assert(x.step === "A"); }
      `,
      "verify/faults/sub/probes.ts": `
        export function checkProbe(x: any): void { assert(x.probe === 1); }
        export function stepB(x: any): void { assert(x.step === "B"); }
      `,
    });

    const byFile = tsWitnesses("verify/faults/entry.ts", "run", read);
    expect(byFile.get("verify/faults/sub/helper.ts")?.get('x.status === "ok"')).toBe(1);
    expect(byFile.get("verify/faults/sub/helper.ts")?.get('x.step === "A"')).toBe(1);
    expect(byFile.get("verify/faults/sub/probes.ts")?.get("x.probe === 1")).toBe(1);
    expect(byFile.get("verify/faults/sub/probes.ts")?.get('x.step === "B"')).toBe(1);
    expect(byFile.has("verify/faults/sub/type_only.ts")).toBe(false);
  });

  test("resolves re-exported entry functions and class methods (named, local, aliased, star)", () => {
    const read = memoryReader({
      "verify/faults/entry.ts": `
        import { localRun } from "./sub/local.ts";
        export { localRun };
        export { run } from "./sub/run.ts";
        export { ExpectedModel as Expected } from "./sub/expected.ts";
        export * from "./sub/star.ts";
      `,
      "verify/faults/sub/local.ts": `
        export function localRun(): void { assert(localOk === true); }
      `,
      "verify/faults/sub/run.ts": `
        import { leaf } from "./leaf.ts";
        export function run(): void { leaf(); }
      `,
      "verify/faults/sub/leaf.ts": `
        export function leaf(): void { assert(leafValue === 42); }
      `,
      "verify/faults/sub/expected.ts": `
        export class ExpectedModel {
          private checkInner(): void { assert(this.barrier === true); }
          verify(): void {
            this.checkInner();
            assert(this.revision === 1);
          }
        }
      `,
      "verify/faults/sub/star.ts": `
        export function starEntry(): void { assert(starOk === true); }
      `,
    });

    const localMap = tsWitnesses("verify/faults/entry.ts", "localRun", read);
    expect(localMap.get("verify/faults/sub/local.ts")?.get("localOk === true")).toBe(1);

    const runMap = tsWitnesses("verify/faults/entry.ts", "run", read);
    expect(runMap.get("verify/faults/sub/leaf.ts")?.get("leafValue === 42")).toBe(1);
    expect(runMap.has("verify/faults/sub/expected.ts")).toBe(false);

    const expectedMap = tsWitnesses("verify/faults/entry.ts", "Expected.verify", read);
    expect(expectedMap.get("verify/faults/sub/expected.ts")?.get("this.revision === 1")).toBe(1);
    expect(expectedMap.get("verify/faults/sub/expected.ts")?.get("this.barrier === true")).toBe(1);
    expect(expectedMap.has("verify/faults/sub/leaf.ts")).toBe(false);

    const starMap = tsWitnesses("verify/faults/entry.ts", "starEntry", read);
    expect(starMap.get("verify/faults/sub/star.ts")?.get("starOk === true")).toBe(1);
  });

  test("resolves imported class constructor and methods without matching unimported classes", () => {
    const read = memoryReader({
      "verify/faults/entry.ts": `
        import { Checker } from "./sub/checker.ts";
        export function run(): void {
          const c = new Checker();
          c.check();
        }
      `,
      "verify/faults/sub/checker.ts": `
        export class Checker {
          constructor() { assert(initOk === true); }
          check(): void { assert(checkedOk === true); }
        }
        export class UnimportedOther {
          check(): void { assert(leakedFromUnimportedClass === true); }
        }
      `,
      "verify/faults/sub/orphan.ts": `
        export class OrphanChecker {
          check(): void { assert(leakedFromOrphanFile === true); }
        }
      `,
    });

    const byFile = tsWitnesses("verify/faults/entry.ts", "run", read);
    expect(byFile.get("verify/faults/sub/checker.ts")?.get("initOk === true")).toBe(1);
    expect(byFile.get("verify/faults/sub/checker.ts")?.get("checkedOk === true")).toBe(1);
    expect(
      byFile.get("verify/faults/sub/checker.ts")?.get("leakedFromUnimportedClass === true"),
    ).toBeUndefined();
    expect(byFile.has("verify/faults/sub/orphan.ts")).toBe(false);
  });

  test("negative control A: unimported sibling submodule is not reachable", () => {
    const read = memoryReader({
      "verify/faults/entry.ts": `
        export function run(): void { assert(entryOnly === 1); }
      `,
      "verify/faults/sub/orphan.ts": `
        export function orphanCheck(): void { assert(secretWitness === 99); }
      `,
    });

    const byFile = tsWitnesses("verify/faults/entry.ts", "run", read);
    expect(byFile.get("verify/faults/entry.ts")?.get("entryOnly === 1")).toBe(1);
    expect(byFile.get("verify/faults/sub/orphan.ts")).toBeUndefined();
  });

  test("negative control B: imported file with uncalled helper is not reachable", () => {
    const read = memoryReader({
      "verify/faults/entry.ts": `
        import { used, importedButUncalled } from "./sub/helper.ts";
        export function run(): void { used(); }
      `,
      "verify/faults/sub/helper.ts": `
        export function used(): void { assert(usedOk === true); }
        export function importedButUncalled(): void { assert(deadWitnessA === true); }
        export function unimportedUnused(): void { assert(deadWitnessB === true); }
      `,
    });

    const byFile = tsWitnesses("verify/faults/entry.ts", "run", read);
    expect(byFile.get("verify/faults/sub/helper.ts")?.get("usedOk === true")).toBe(1);
    expect(byFile.get("verify/faults/sub/helper.ts")?.get("deadWitnessA === true")).toBeUndefined();
    expect(byFile.get("verify/faults/sub/helper.ts")?.get("deadWitnessB === true")).toBeUndefined();
  });

  test("negative control C: removing the call to an imported helper breaks reachability", () => {
    const helperSrc = `export function checkInvariant(): void { assert(invariantHolds === true); }`;
    const connected = tsWitnesses(
      "verify/faults/entry.ts",
      "run",
      memoryReader({
        "verify/faults/entry.ts": `
          import { checkInvariant } from "./sub/helper.ts";
          export function run(): void { checkInvariant(); }
        `,
        "verify/faults/sub/helper.ts": helperSrc,
      }),
    );
    expect(connected.get("verify/faults/sub/helper.ts")?.get("invariantHolds === true")).toBe(1);

    const disconnected = tsWitnesses(
      "verify/faults/entry.ts",
      "run",
      memoryReader({
        "verify/faults/entry.ts": `
          import { checkInvariant } from "./sub/helper.ts";
          export function run(): void { /* checkInvariant(); */ }
        `,
        "verify/faults/sub/helper.ts": helperSrc,
      }),
    );
    expect(
      disconnected.get("verify/faults/sub/helper.ts")?.get("invariantHolds === true"),
    ).toBeUndefined();
  });

  test("negative control D: relative import escaping above dirname(entryPath) is ignored", () => {
    const read = memoryReader({
      "verify/faults/entry.ts": `
        import { escaped } from "../upgrades/escape.ts";
        import { viaSub } from "./sub/bridge.ts";
        export function run(): void {
          escaped();
          viaSub();
        }
      `,
      "verify/faults/sub/bridge.ts": `
        import { escaped } from "../../upgrades/escape.ts";
        export function viaSub(): void {
          escaped();
          assert(inDirOk === true);
        }
      `,
      "verify/upgrades/escape.ts": `
        export function escaped(): void { assert(escapedWitness === true); }
      `,
    });

    const byFile = tsWitnesses("verify/faults/entry.ts", "run", read);
    expect(byFile.get("verify/faults/sub/bridge.ts")?.get("inDirOk === true")).toBe(1);
    expect(byFile.get("verify/upgrades/escape.ts")).toBeUndefined();
    expect(normalizeTsAssert("  a === 1; ")).toBe("a === 1");
  });
});
