import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dir, "..", "..");

export const CASES = new Set<string>([
  ...Array.from({ length: 70 }, (_, i) => `C${String(i + 1).padStart(3, "0")}`),
  "C096",
  "C098",
  "C099",
  "C100",
]);

export const UPGRADES = new Set<string>(
  Array.from({ length: 12 }, (_, i) => `U${String(i + 1).padStart(2, "0")}`),
);

// Independent entry points for the cross-process Bun campaigns. Some groups share a module.
export const CAMPAIGN_CASES: Record<string, readonly [string, string]> = {
  "fault/active_wake": ["verify/faults/fault_race.ts", "active_wake"],
  "fault/wait_registration": ["verify/faults/fault_race.ts", "wait_registration"],
  "fault/three_way": ["verify/faults/fault_race.ts", "three_way"],
  "fault/catalogue": ["verify/faults/fault_catalogue.ts", "catalogue"],
  "fault/payment_commit": ["verify/faults/fault_commit.ts", "interrupted_payment"],
  "fault/compensation": ["verify/faults/fault_compensation.ts", "compensate"],
  "fault/journal": ["verify/faults/fault_transactions.ts", "Expected.verify"],
  "fault/completion": ["verify/faults/fault_boundaries.ts", "completion"],
  "fault/children": ["verify/faults/fault_boundaries.ts", "children"],
  "fault/lease_boundary": ["verify/faults/fault_expiry.ts", "historical_expiry"],
  "fault/retry-and-lease": ["verify/faults/fault_retry.ts", "retry_and_lease"],
  "fault/legacy_collision": ["verify/faults/fault_collision.ts", "legacy_collision"],
  "fault/submission": ["verify/faults/fault_submission.ts", "submission"],
  "history/upgrade": ["verify/upgrades/test-journal-upgrade.ts", "__main__"],
  "history/protocol": ["verify/upgrades/definition-protocol.ts", "verify_protocol"],
  "history/old": ["verify/upgrade-probes/old_pool.ts", "probe"],
  "history/pre": ["verify/upgrade-probes/pre_send.ts", "probe"],
  "history/migration": ["verify/upgrade-probes/migration.ts", "run"],
  "history/relay": ["verify/upgrade-probes/late_sender.ts", "probe"],
};

export type Counter = Map<string, number>;
export type SourceReader = (source: string) => string;

export function requireCondition(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

export function bump(counter: Counter, key: string, delta = 1): void {
  counter.set(key, (counter.get(key) ?? 0) + delta);
}

export function mergeCounters(target: Counter, source: Counter): void {
  for (const [k, v] of source) {
    target.set(k, (target.get(k) ?? 0) + v);
  }
}

export function reachable(graph: Map<string, Set<string>>, start: string): Set<string> {
  const pending = [start];
  const visited = new Set<string>();
  while (pending.length > 0) {
    const name = pending.pop()!;
    if (graph.has(name) && !visited.has(name)) {
      visited.add(name);
      for (const next of graph.get(name)!) {
        pending.push(next);
      }
    }
  }
  return visited;
}

const defaultSourceCache = new Map<string, string>();
export function readSource(source: string): string {
  let content = defaultSourceCache.get(source);
  if (content === undefined) {
    content = readFileSync(join(ROOT, source), "utf8");
    defaultSourceCache.set(source, content);
  }
  return content;
}
