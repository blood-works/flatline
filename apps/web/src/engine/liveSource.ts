import type { ActivityIntent, AuditEntry, FramePacket, LiveFrameResponse, StatechartEntry } from "./contracts.ts";
import type { SimDataSource, SourceStatus } from "./dataSource.ts";

const LIVE_FAMILIES = ["payment", "order", "doc", "batch"] as const;
const LIVE_POLL_INTERVAL_MS = 350;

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

  let session: AbortController | null = null;
  let sinceSeq = 0;
  let pausedQueues = new Set<string>();
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let reading: Promise<FramePacket | null> | null = null;
  let onFrameCb: ((frame: FramePacket, status?: SourceStatus) => void) | null = null;
  let onStatusCb: ((status: SourceStatus) => void) | null = null;

  const clearPoll = (): void => {
    if (pollTimer !== null) {
      clearTimeoutImpl(pollTimer);
      pollTimer = null;
    }
    session?.abort();
    session = null;
    reading = null;
  };

  const readFrame = async (signal: AbortSignal): Promise<FramePacket | null> => {
    try {
      const res = await fetchImpl(`${apiBase}/live/frame?since_seq=${sinceSeq}`, {
        method: "GET",
        signal,
        headers: { accept: "application/json" },
      });
      if (signal.aborted) return null;
      if (!res.ok) {
        onStatusCb?.({
          connected: false,
          backendAvailable: res.status !== 503,
          error: res.status === 503 ? "Live cluster hub unreachable" : `Live hub HTTP ${res.status}`,
        });
        return null;
      }
      const data = (await res.json()) as LiveFrameResponse;
      if (signal.aborted) return null;
      sinceSeq = data.cursor_reset ? data.seq : Math.max(sinceSeq, data.seq);
      pausedQueues = new Set(data.frame.paused_queues);
      const status: SourceStatus = {
        connected: true,
        backendAvailable: true,
        error: null,
        liveStats: data.stats,
      };
      const mergedFrame: FramePacket = { ...data.frame, cursor_reset: data.cursor_reset };
      onFrameCb?.(mergedFrame, status);
      return mergedFrame;
    } catch (err) {
      if (signal.aborted || (err instanceof Error && err.name === "AbortError")) return null;
      onStatusCb?.({
        connected: false,
        backendAvailable: false,
        error: err instanceof Error ? err.message : "Live cluster connection error",
      });
      return null;
    }
  };

  // One cursor per session. Polls can share a read. A completed command needs
  // the next delta, never a read that began before its acknowledgement.
  async function fetchFrameOnce(reason: "poll" | "action" | "reset" = "poll") {
    const signal = session?.signal;
    if (!signal) return null;
    if (reading && reason !== "poll") await reading;
    if (signal.aborted) return null;
    if (reading) return reading;
    if (reason === "reset") sinceSeq = 0;
    const request = readFrame(signal);
    reading = request;
    try {
      return await request;
    } finally {
      if (reading === request) reading = null;
    }
  }

  async function poll(signal: AbortSignal): Promise<void> {
    await fetchFrameOnce();
    if (signal.aborted) return;
    pollTimer = setTimeoutImpl(() => {
      pollTimer = null;
      void poll(signal);
    }, pollIntervalMs);
  }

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
      session = new AbortController();
      pausedQueues.clear();
      sinceSeq = 0;
      onFrameCb = onFrame;
      onStatusCb = onStatus ?? null;
      await poll(session.signal);
    },

    stop() {
      onFrameCb = null;
      onStatusCb = null;
      clearPoll();
    },

    async step() {
      return fetchFrameOnce();
    },

    async setScenario() {
      return fetchFrameOnce("reset");
    },

    async triggerAction(action) {
      const signal = session?.signal;
      if (!signal) return null;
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
          if (!Number.isSafeInteger(action.expectedAttempt) || action.expectedAttempt < 1) {
            throw new Error("Invalid reconciliation attempt");
          }
          const outcome =
            action.outcome === "ConfirmedSucceeded"
              ? { ConfirmedSucceeded: { output_json: action.outputJson ?? "{}" } }
              : action.outcome === "ConfirmedFailed"
                ? { ConfirmedFailed: { detail: action.detail ?? "operator confirmed failed" } }
                : "ConfirmedNotExecuted";
          res = await postJson("/admin/v1/intents/reconcile", {
            idempotency_key: action.idempotencyKey,
            expected_attempt: action.expectedAttempt,
            outcome,
            evidence: action.evidence,
          });
          break;
        }
        case "replay_dlq":
          if (!Number.isSafeInteger(action.expectedAttempt) || action.expectedAttempt < 1) {
            throw new Error("Invalid replay attempt");
          }
          res = await postJson("/admin/v1/intents/replay", {
            idempotency_key: action.idempotencyKey,
            expected_attempt: action.expectedAttempt,
            evidence: action.evidence,
            reason: action.reason ?? "operator replay via web console",
          });
          break;
      }

      if (signal.aborted) return null;
      if (!res.ok) {
        onStatusCb?.({
          connected: res.status !== 503,
          backendAvailable: res.status !== 503,
          error: `Action ${action.kind} failed (HTTP ${res.status})`,
        });
        return null;
      }
      return fetchFrameOnce("action");
    },

    async inspectWorkflow(workflowId) {
      const signal = session?.signal;
      if (!signal) return null;
      const res = await fetchImpl(`${apiBase}/admin/v1/workflows/${encodeURIComponent(workflowId)}`, {
        method: "GET",
        signal,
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
      const signal = session?.signal;
      if (!signal) return [];
      const res = await fetchImpl(`${apiBase}/admin/v1/statecharts`, {
        method: "GET",
        signal,
        headers: { accept: "application/json" },
      });
      if (!res.ok) return [];
      const types = (await res.json()) as string[];
      const entries: StatechartEntry[] = [];
      for (const wfType of types) {
        if (signal.aborted) return [];
        const chartRes = await fetchImpl(`${apiBase}/admin/v1/statecharts/${encodeURIComponent(wfType)}`, {
          method: "GET",
          signal,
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
