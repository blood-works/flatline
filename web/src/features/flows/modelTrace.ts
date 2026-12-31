import type { FramePacket, LiveSnapshot, VisualEvent } from "../../engine/contracts.ts";
import type { WasmBridge } from "../../engine/wasmBridge.ts";

// Sandbox inputs from the published captures. The supply run interleaves all
// four workflow families, so the highlighted order isn't the first workflow.
export const scenarios = {
  supply: {
    seed: 88,
    id: "ord:s88-ord-6",
    spawn: 1,
    crash: 8,
    activity: "reserve_stock",
    last: 36,
    final: "Completed",
  },
  trade: {
    seed: 2,
    id: "pay:s2-tx-1",
    spawn: 0,
    crash: 2,
    activity: "debit_source",
    last: 13,
    final: "Settled",
  },
  shop: {
    seed: 42,
    id: "ord:s42-ord-1",
    spawn: 1,
    crash: 10,
    activity: "ship_order",
    last: 12,
    final: "Completed",
  },
  document: {
    seed: 5,
    id: "doc:s5-doc-1",
    spawn: 2,
    crash: 11,
    activity: "index_doc",
    last: 16,
    final: "Indexed",
  },
  batch: {
    seed: 1,
    id: "batch:s1-batch-1",
    spawn: 3,
    crash: 10,
    activity: "process_batch_item",
    last: 24,
    final: "Converged",
  },
};

export type Family = keyof typeof scenarios;

const supplyTraffic: Record<number, number[]> = {
  0: [0, 2, 2, 0],
  1: [3],
  3: [1],
  9: [1],
  14: [3],
  16: [2],
  19: [0],
  25: [1],
  27: [3],
  29: [2],
  33: [0],
};

type WorkflowState = { phase: string } & (
  | { from_account: number; to_account: number; amount: number }
  | { quantity: number; sku_id: number; amount_cents: number; auth_id: string; tracking_id: string }
  | { fast_confidence_bps: number; fallback_confidence_bps: number; index_id: string; reviewer: string }
  | {
      batch_id: string;
      expected_children: number;
      tracker: {
        CompletedWithReport?: { total: number; succeeded: number; failed: number; dead_lettered: number };
      };
    }
);

export type Snapshot = Pick<
  LiveSnapshot,
  | "tick"
  | "violations"
  | "bank_accounts"
  | "bank_pending_clearing"
  | "sku_available"
  | "sku_reserved"
  | "sku_shipped"
> & {
  state: WorkflowState | null;
  sequence: number;
  unknown: number;
  doubleExecutions: number;
};

export interface Trace {
  id: string;
  frames: Snapshot[];
  events: VisualEvent[];
}

export function interruptedWorkflow(family: Family) {
  return family === "batch" ? "batch-child:s1-batch-1:1" : scenarios[family].id;
}

export function simulate(bridge: WasmBridge, family: Family): Trace {
  const { id, seed, last, spawn, crash, activity } = scenarios[family];
  const handle = bridge.createSession("Sandbox", seed);
  const events: VisualEvent[] = [];
  const frames: Snapshot[] = [];
  let spawned = false;

  function collect(packet: FramePacket) {
    events.push(...packet.events);
    spawned ||= packet.events.some((e) => "MissionSpawned" in e && e.MissionSpawned.workflow_id === id);
    return packet;
  }

  try {
    for (let tick = 0; tick <= last; tick++) {
      let packet = tick ? collect(bridge.step(handle)) : undefined;
      if (family === "supply" && (tick === 2 || tick === 7)) {
        packet = collect(bridge.action(handle, "toggle_queue", 0, "sim.orders"));
      }
      const missions = family === "supply" ? supplyTraffic[tick] : tick === 0 ? [spawn] : [];
      for (const kind of missions ?? []) packet = collect(bridge.action(handle, "spawn_mission", kind));
      if (!packet || packet.snapshot.tick !== tick) throw new Error("Sandbox step out of sequence");

      if (tick === crash) {
        const pod = packet.pods.find((p) => p.active && p.workflow_id === interruptedWorkflow(family));
        if (pod?.activity !== activity) throw new Error(`Expected an active ${activity} worker`);
        packet = collect(bridge.action(handle, "crash_pod", pod.pod_idx));
      }
      const s = packet.snapshot;
      frames.push({
        tick,
        sequence: events.length,
        state: spawned ? JSON.parse(bridge.inspect(handle, id).state_json) : null,
        unknown: s.unknown_outcomes_pending,
        doubleExecutions: s.double_executions,
        violations: s.violations,
        bank_accounts: s.bank_accounts,
        bank_pending_clearing: s.bank_pending_clearing,
        sku_available: s.sku_available,
        sku_reserved: s.sku_reserved,
        sku_shipped: s.sku_shipped,
      });
    }
    return { id, frames, events };
  } finally {
    bridge.destroySession(handle);
  }
}
