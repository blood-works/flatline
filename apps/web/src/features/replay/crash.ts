import { interruptedWorkflow, scenarios, simulate, type Family } from "../flows/modelTrace.ts";
import type { WasmBridge } from "../../engine/wasmBridge.ts";
import { projectFlow } from "../flows/model.ts";

export const crashFamilies: Record<string, Family> = {
  "payments.account-transfer": "trade",
  "retail.order-fulfilment": "shop",
  "documents.review-and-index": "document",
  "data.partitioned-import": "batch",
};

// Use the simulator's synthetic authority and the same verification as the
// public captures. Never fall back to a recording for an interactive crash.
export function crashRun(bridge: WasmBridge, family: Family) {
  const trace = simulate(bridge, family);
  const { proof } = projectFlow(family, trace);
  const { seed, activity } = scenarios[family];
  const target = interruptedWorkflow(family);
  let attempts = 0, effects = 0, key = "", resolution = "";
  const frames = trace.frames.map((frame, tick) => {
    const events = trace.events.slice(trace.frames[tick - 1]?.sequence ?? 0, frame.sequence);
    for (const e of events) {
      if ("UnknownShieldRaised" in e && e.UnknownShieldRaised.workflow_id === target) key = e.UnknownShieldRaised.idempotency_key;
      if ("ReconcilerProbed" in e && e.ReconcilerProbed.workflow_id === target) resolution = e.ReconcilerProbed.resolution;
      if ("PodClaimed" in e && e.PodClaimed.workflow_id === target && e.PodClaimed.activity === activity) attempts++;
      if ("ExternalEffectApplied" in e && e.ExternalEffectApplied.workflow_id === target && e.ExternalEffectApplied.activity === activity) effects++;
    }
    return { tick, phase: frame.state?.phase, key, resolution, attempts, effects,
      unknown: frame.unknown, doubleExecutions: frame.doubleExecutions, events };
  });
  return { workflow: trace.id, target, activity, seed, frames, proof };
}

export type Run = ReturnType<typeof crashRun>;

export function crashCheckpoint(run: Run, tick: number) {
  const { workflow, target, activity, seed, frames, proof } = run;
  return {
    mode: "Local Blood WASM sandbox", workflow, target, activity, seed, crashTick: proof.faultTick,
    frame: frames[tick],
    reproduce: "Run npm run test:flows in apps/web/ after building the WASM. Compare the seed, worker, key, claims, matching probe and effect count. The native test is a separate fixture.",
  };
}
