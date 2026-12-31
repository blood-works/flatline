import type {
  ActivityIntent,
  AuditEntry,
  FramePacket,
  LiveClusterStats,
  LiveFrameResponse,
  ScenarioId,
  SimAction,
  SimMode,
  StatechartEntry,
  WorkflowInspectDetail,
} from "./contracts.ts";
import { loadWasmBridge, type WasmBridge, type WasmBridgeOptions } from "./wasmBridge.ts";

export interface SourceStatus {
  connected: boolean;
  backendAvailable: boolean;
  error: string | null;
  liveStats?: LiveClusterStats | null;
}

export interface SimDataSource {
  readonly mode: SimMode;
  start(
    onFrame: (frame: FramePacket, status?: SourceStatus) => void,
    onStatus?: (status: SourceStatus) => void,
  ): Promise<void>;
  stop(): void;
  /** Emits the new frame via `onFrame` (the single delivery path consumed by `SimController`). */
  step(): Promise<FramePacket | null>;
  /** Emits the reset frame via `onFrame` (the single delivery path consumed by `SimController`). */
  setScenario(scenario: ScenarioId, seed: number): Promise<FramePacket | null>;
  /** Emits the resulting frame via `onFrame` (the single delivery path consumed by `SimController`). */
  triggerAction(action: SimAction): Promise<FramePacket | null>;
  inspectWorkflow(workflowId: string): Promise<WorkflowInspectDetail | null>;
  getStatecharts(): Promise<StatechartEntry[]>;
}

const LIVE_FAMILIES = ["payment", "order", "doc", "batch"] as const;
const LIVE_POLL_INTERVAL_MS = 350;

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
  let onStatusCb: ((status: SourceStatus) => void) | null = null;

  const ensureSession = async (): Promise<WasmBridge> => {
    if (!bridge) {
      bridge = options.bridgeFactory
        ? await options.bridgeFactory()
        : await loadWasmBridge({ wasmUrl: options.wasmUrl, loadBytes: options.loadBytes });
    }
    if (handle === 0n) {
      handle = bridge.createSession(scenario, seed);
    }
    return bridge;
  };

  return {
    mode: "wasm",

    async start(onFrame, onStatus) {
      active = true;
      onFrameCb = onFrame;
      onStatusCb = onStatus ?? null;
      try {
        const b = await ensureSession();
        if (!active) return;
        const first = b.step(handle, 1);
        if (!active) return;
        pausedQueues = new Set(first.paused_queues);
        lastFrame = first;
        const st: SourceStatus = { connected: true, backendAvailable: true, error: null, liveStats: null };
        onStatusCb?.(st);
        onFrameCb?.(first, st);
      } catch (err) {
        if (!active) return;
        onStatusCb?.({
          connected: false,
          backendAvailable: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },

    stop() {
      active = false;
      onFrameCb = null;
      onStatusCb = null;
      if (bridge && handle !== 0n) {
        bridge.destroySession(handle);
        handle = 0n;
      }
      if (bridge) {
        bridge.dispose();
        bridge = null;
      }
    },

    async step() {
      if (!active || !bridge || handle === 0n) return null;
      const frame = bridge.step(handle, 1);
      pausedQueues = new Set(frame.paused_queues);
      lastFrame = frame;
      onFrameCb?.(frame, { connected: true, backendAvailable: true, error: null, liveStats: null });
      return frame;
    },

    async setScenario(nextScenario, nextSeed) {
      scenario = nextScenario;
      seed = nextSeed;
      if (!active) return null;
      const b = await ensureSession();
      if (handle !== 0n) {
        b.destroySession(handle);
      }
      handle = b.createSession(scenario, seed);
      const frame = b.step(handle, 1);
      pausedQueues = new Set(frame.paused_queues);
      lastFrame = frame;
      onFrameCb?.(frame, { connected: true, backendAvailable: true, error: null, liveStats: null });
      return frame;
    },

    async triggerAction(action) {
      if (!active || !bridge || handle === 0n) return null;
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
      pausedQueues = new Set(frame.paused_queues);
      lastFrame = frame;
      onFrameCb?.(frame, { connected: true, backendAvailable: true, error: null, liveStats: null });
      return frame;
    },

    async inspectWorkflow(workflowId) {
      if (!active || !bridge || handle === 0n) return null;
      return bridge.inspect(handle, workflowId);
    },

    async getStatecharts() {
      const b = await ensureSession();
      return b.getStatecharts();
    },
  };
}

export interface LiveSourceOptions {
  apiBase?: string;
  pollIntervalMs?: number;
  fetchImpl?: typeof fetch;
  setTimeoutImpl?: typeof setTimeout;
  clearTimeoutImpl?: typeof clearTimeout;
}

interface AdminWorkflowDetail {
  envelope: {
    workflow_id: string;
    workflow_type: string;
    status_tag: string;
    revision: number;
    state_json: string;
  };
  intents: ActivityIntent[];
  audit_log: AuditEntry[];
}

export function createLiveClusterSource(options: LiveSourceOptions = {}): SimDataSource {
  const apiBase = (options.apiBase ?? "/api/live").replace(/\/+$/, "");
  const pollIntervalMs = options.pollIntervalMs ?? LIVE_POLL_INTERVAL_MS;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const setTimeoutImpl = options.setTimeoutImpl ?? globalThis.setTimeout;
  const clearTimeoutImpl = options.clearTimeoutImpl ?? globalThis.clearTimeout;

  let active = false;
  let sinceSeq = 0;
  let pausedQueues = new Set<string>();
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let inflightAbort: AbortController | null = null;
  let onFrameCb: ((frame: FramePacket, status?: SourceStatus) => void) | null = null;
  let onStatusCb: ((status: SourceStatus) => void) | null = null;

  const clearPoll = (): void => {
    if (pollTimer !== null) {
      clearTimeoutImpl(pollTimer);
      pollTimer = null;
    }
    if (inflightAbort) {
      inflightAbort.abort();
      inflightAbort = null;
    }
  };

  const scheduleNext = (): void => {
    if (!active) return;
    pollTimer = setTimeoutImpl(() => {
      pollTimer = null;
      void pollOnce();
    }, pollIntervalMs);
  };

  const fetchFrameOnce = async (): Promise<FramePacket | null> => {
    if (!active) return null;
    const ctrl = new AbortController();
    inflightAbort = ctrl;
    try {
      const res = await fetchImpl(`${apiBase}/live/frame?since_seq=${sinceSeq}`, {
        method: "GET",
        signal: ctrl.signal,
        headers: { accept: "application/json" },
      });
      if (!active) return null;
      if (!res.ok) {
        onStatusCb?.({
          connected: false,
          backendAvailable: res.status !== 503,
          error: res.status === 503 ? "Live cluster hub unreachable" : `Live hub HTTP ${res.status}`,
        });
        return null;
      }
      const data = (await res.json()) as LiveFrameResponse;
      if (!active) return null;
      sinceSeq = data.cursor_reset ? data.seq : Math.max(sinceSeq, data.seq);
      pausedQueues = new Set(data.frame.paused_queues);
      const status: SourceStatus = {
        connected: true,
        backendAvailable: true,
        error: null,
        liveStats: data.stats,
      };
      const mergedFrame: FramePacket = { ...data.frame, cursor_reset: data.cursor_reset };
      onStatusCb?.(status);
      onFrameCb?.(mergedFrame, status);
      return mergedFrame;
    } catch (err) {
      if (!active || (err instanceof Error && err.name === "AbortError")) return null;
      onStatusCb?.({
        connected: false,
        backendAvailable: false,
        error: err instanceof Error ? err.message : "Live cluster connection error",
      });
      return null;
    } finally {
      if (inflightAbort === ctrl) {
        inflightAbort = null;
      }
    }
  };

  const pollOnce = async (): Promise<void> => {
    await fetchFrameOnce();
    scheduleNext();
  };

  const postJson = async (path: string, body?: unknown): Promise<Response> => {
    return fetchImpl(`${apiBase}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  };

  return {
    mode: "live",

    async start(onFrame, onStatus) {
      clearPoll();
      active = true;
      sinceSeq = 0;
      onFrameCb = onFrame;
      onStatusCb = onStatus ?? null;
      await fetchFrameOnce();
      scheduleNext();
    },

    stop() {
      active = false;
      onFrameCb = null;
      onStatusCb = null;
      clearPoll();
    },

    async step() {
      return fetchFrameOnce();
    },

    async setScenario() {
      sinceSeq = 0;
      return fetchFrameOnce();
    },

    async triggerAction(action) {
      if (!active) return null;
      let res: Response;
      switch (action.kind) {
        case "spawn_mission": {
          const family = LIVE_FAMILIES[Math.abs(action.familyIdx) % LIVE_FAMILIES.length];
          res = await postJson("/live/events", { family, emitter_label: "web-console" });
          break;
        }
        case "crash_pod": {
          const target = action.workerTarget ?? (action.podIdx === 1 ? "worker-beta" : "worker-alpha");
          res = await postJson("/live/chaos", { kind: "crash_worker", target });
          break;
        }
        case "power_cut":
          res = await postJson("/live/chaos", { kind: "queue_outage" });
          break;
        case "dup_webhook":
          res = await postJson("/live/chaos", { kind: "dup_flood" });
          break;
        case "comms_jam":
          res = await postJson("/live/chaos", { kind: "comms_jam", target: action.queue });
          break;
        case "toggle_queue": {
          const currentlyPaused = pausedQueues.has(action.queue);
          const shouldPause = action.paused ?? !currentlyPaused;
          const op = shouldPause ? "pause" : "resume";
          res = await postJson(`/admin/v1/queues/${encodeURIComponent(action.queue)}/${op}`);
          break;
        }
        case "reconcile_intent": {
          const outcome =
            action.outcome === "ConfirmedSucceeded"
              ? { ConfirmedSucceeded: { output_json: action.outputJson ?? "{}" } }
              : action.outcome === "ConfirmedFailed"
                ? { ConfirmedFailed: { detail: action.detail ?? "operator confirmed failed" } }
                : "ConfirmedNotExecuted";
          res = await postJson("/admin/v1/intents/reconcile", {
            idempotency_key: action.idempotencyKey,
            outcome,
          });
          break;
        }
        case "replay_dlq":
          res = await postJson("/admin/v1/intents/replay", {
            idempotency_key: action.idempotencyKey,
            reason: action.reason ?? "operator replay via web console",
          });
          break;
      }

      if (!res.ok) {
        onStatusCb?.({
          connected: res.status !== 503,
          backendAvailable: res.status !== 503,
          error: `Action ${action.kind} failed (HTTP ${res.status})`,
        });
        return null;
      }
      return fetchFrameOnce();
    },

    async inspectWorkflow(workflowId) {
      if (!active) return null;
      const res = await fetchImpl(`${apiBase}/admin/v1/workflows/${encodeURIComponent(workflowId)}`, {
        method: "GET",
        headers: { accept: "application/json" },
      });
      if (!res.ok) return null;
      const detail = (await res.json()) as AdminWorkflowDetail;
      return {
        workflow_id: detail.envelope.workflow_id,
        workflow_type: detail.envelope.workflow_type,
        status_tag: detail.envelope.status_tag,
        revision: detail.envelope.revision,
        state_json: detail.envelope.state_json,
        audits: detail.audit_log,
        intents: detail.intents,
      };
    },

    async getStatecharts() {
      const res = await fetchImpl(`${apiBase}/admin/v1/statecharts`, {
        method: "GET",
        headers: { accept: "application/json" },
      });
      if (!res.ok) return [];
      const types = (await res.json()) as string[];
      const entries: StatechartEntry[] = [];
      for (const wfType of types) {
        const chartRes = await fetchImpl(`${apiBase}/admin/v1/statecharts/${encodeURIComponent(wfType)}`, {
          method: "GET",
          headers: { accept: "application/json" },
        });
        if (!chartRes.ok) continue;
        const chart = (await chartRes.json()) as { workflow_type: string; mermaid: string };
        entries.push({
          name: chart.workflow_type,
          workflow_type: chart.workflow_type,
          mermaid: chart.mermaid,
        });
      }
      return entries;
    },
  };
}
