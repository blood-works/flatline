/** Shared types, constants, and assertion primitives for FL-37 failover rehearsal. */
export const CASES = ["takeover", "kill", "receipt", "lost", "occurrence"] as const;
export type FailoverCase = (typeof CASES)[number];

export class FailoverAssertionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FailoverAssertionError";
  }
}

export function assertEq(ok: unknown, message: string): asserts ok {
  if (!ok) {
    throw new FailoverAssertionError(message);
  }
}

export function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}
