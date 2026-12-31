import type { FramePacket, ScenarioId } from "./contracts.ts";
import type { SimDataSource, SourceStatus } from "./dataSource.ts";
import type { WasmBridge, WasmBridgeOptions } from "./wasmBridge.ts";

export interface WasmSourceOptions extends WasmBridgeOptions {
  initialScenario?: ScenarioId;
  initialSeed?: number;
  bridgeFactory?: () => Promise<WasmBridge>;
}

export function createWasmSandboxSource(options: WasmSourceOptions = {}): SimDataSource {
  let bridge: WasmBridge | null = null;
  let handle: bigint = 0n;
  let scenario: ScenarioId = options.initialScenario ?? "CommsBlackout";
  let seed: number = options.initialSeed ?? 1;
  let active = false;
  let pausedQueues = new Set<string>();
  let lastFrame: FramePacket | null = null;
  let onFrameCb: ((frame: FramePacket, status?: SourceStatus) => void) | null = null;
  let loading: AbortController | null = null;

  function publish(frame: FramePacket, started: number): FramePacket {
    const lastStepMs = performance.now() - started;
    pausedQueues = new Set(frame.paused_queues);
    lastFrame = frame;
    onFrameCb?.(frame, { connected: true, backendAvailable: true, error: null, liveStats: null, lastStepMs });
    return frame;
  }

  function resetSession() {
    if (!bridge) return null;
    const started = performance.now();
    if (handle !== 0n) {
      bridge.destroySession(handle);
      handle = 0n;
    }
    handle = bridge.createSession(scenario, seed);
    return publish(bridge.step(handle, 1), started);
  }

  function stop() {
    active = false;
    loading?.abort();
    loading = null;
    onFrameCb = null;
    lastFrame = null;
    if (handle !== 0n) bridge?.destroySession(handle);
    handle = 0n;
    bridge?.dispose();
    bridge = null;
  }

  return {
    mode: "wasm",

    async start(onFrame, onStatus) {
      stop();
      active = true;
      onFrameCb = onFrame;
      const request = new AbortController();
      loading = request;
      const signal = options.signal ? AbortSignal.any([request.signal, options.signal]) : request.signal;
      try {
        const loaded = options.bridgeFactory
          ? await options.bridgeFactory()
          : await (await import("./wasmBridge.ts")).loadWasmBridge({ ...options, signal });
        // A custom loader or streaming compiler can finish after a mode switch.
        if (signal.aborted) {
          loaded.dispose();
          return;
        }
        bridge = loaded;
        resetSession();
      } catch (err) {
        if (signal.aborted) return;
        onStatus?.({
          connected: false,
          backendAvailable: false,
          error: err instanceof Error ? err.message : String(err),
        });
      } finally {
        if (loading === request) loading = null;
      }
    },

    stop,

    async step() {
      if (!active || !bridge || handle === 0n) return null;
      const started = performance.now();
      return publish(bridge.step(handle, 1), started);
    },

    async setScenario(nextScenario, nextSeed) {
      // A pending start reads the latest scenario without instantiating a second bridge.
      scenario = nextScenario;
      seed = nextSeed;
      return active ? resetSession() : null;
    },

    async triggerAction(action) {
      if (!active || !bridge || handle === 0n) return null;
      const started = performance.now();
      let frame: FramePacket;
      switch (action.kind) {
        case "crash_pod":
          frame = bridge.action(handle, "crash_pod", action.podIdx, "");
          break;
        case "power_cut":
          frame = bridge.action(handle, "power_cut", 0, "");
          break;
        case "dup_webhook":
          frame = bridge.action(handle, "dup_webhook", 0, "");
          break;
        case "comms_jam":
          if (!pausedQueues.has(action.queue)) {
            frame = bridge.action(handle, "toggle_queue", 0, action.queue);
          } else {
            frame = lastFrame ?? bridge.step(handle, 1);
          }
          break;
        case "toggle_queue":
          if (action.paused === undefined || action.paused !== pausedQueues.has(action.queue)) {
            frame = bridge.action(handle, "toggle_queue", 0, action.queue);
          } else {
            frame = lastFrame ?? bridge.step(handle, 1);
          }
          break;
        case "spawn_mission":
          frame = bridge.action(handle, "spawn_mission", action.familyIdx, "");
          break;
        case "reconcile_intent":
        case "replay_dlq":
          // WASM sandbox auto-reconciles deterministically; step once to advance visual telemetry.
          frame = bridge.step(handle, 1);
          break;
      }
      return publish(frame, started);
    },

    async inspectWorkflow(workflowId) {
      if (!active || !bridge || handle === 0n) return null;
      return bridge.inspect(handle, workflowId);
    },

    async getStatecharts() {
      return bridge?.getStatecharts() ?? [];
    },
  };
}
