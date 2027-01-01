/** Ensure that missing or duplicated safety results block a release. */
import { describe, expect, test } from "bun:test";

import { type FaultRow, RELEASE, requiredFor, verify } from "./fault-verdict.ts";

describe("fault verdict", () => {
  test("remove every required result", () => {
    expect(RELEASE.length).toBe(84);
    const selected = requiredFor(true, true, true, true);
    verify(RELEASE, selected, true);
    for (let i = 0; i < RELEASE.length; i++) {
      const withoutOne = [...RELEASE.slice(0, i), ...RELEASE.slice(i + 1)];
      expect(() => verify(withoutOne, selected, true)).toThrow();
    }
  });

  test("missing backend or mode", () => {
    for (const selection of [
      [false, true, true, true],
      [true, false, true, true],
      [true, true, false, true],
      [true, true, true, false],
    ] as const) {
      const requested = requiredFor(...selection);
      verify(requested, requested, false);
      expect(() => verify(requested, requested, true)).toThrow();
    }
  });

  test("duplicate, unknown and empty", () => {
    const cases: FaultRow[][] = [
      [],
      [...RELEASE, RELEASE[0]],
      [...RELEASE, ["pg", "other", 0]],
    ];
    for (const rows of cases) {
      expect(() => verify(rows, RELEASE, true)).toThrow();
    }
  });
});
