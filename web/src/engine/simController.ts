import type {
  ChallengeState,
  FramePacket,
  HudSnapshot,
  ScenarioId,
  SimAction,
  SimMode,
  SimSpeed,
  VisualEvent,
  WorkflowInspectDetail,
} from "./contracts.ts";
import { INITIAL_BANK_TOTAL, INITIAL_TOTAL_STOCK, getVisualEventKind } from "./contracts.ts";
import {
  createLiveClusterSource,
  createWasmSandboxSource,
  type SimDataSource,
  type SourceStatus,
} from "./dataSource.ts";

const MAX_RECENT_VISUAL_EVENTS = 64;
const DEFAULT_HUD_THROTTLE_MS = 83; // ~12 Hz
const DEFAULT_BASE_TICK_MS = 650;

export interface SimControllerOptions {
  initialMode?: SimMode;
  initialScenario?: ScenarioId;
  initialSeed?: number;
  initialSpeed?: SimSpeed;
  hudThrottleMs?: number;
  baseTickMs?: number;
  nowMs?: () => number;
  setTimeoutImpl?: typeof setTimeout;
  clearTimeoutImpl?: typeof clearTimeout;
  createWasmSource?: (scenario: ScenarioId, seed: number) => SimDataSource;
  createLiveSource?: () => SimDataSource;
}

export interface SimController {
  start(): Promise<void>;
  stop(): void;
  subscribeHud(cb: () => void): () => void;
  getHudSnapshot(): HudSnapshot;
  subscribeRawFrame(cb: (frame: FramePacket, events: VisualEvent[]) => void): () => void;
  setMode(mode: SimMode): Promise<void>;
  setScenario(scenario: ScenarioId, seed?: number): Promise<void>;
  setSpeed(speed: SimSpeed): void;
  setPaused(paused: boolean): void;
  triggerAction(action: SimAction): Promise<boolean>;
  inspectWorkflow(workflowId: string): Promise<void>;
  clearSelection(): void;
  highlightService(serviceId: string | null): void;
  markChallenge(step: keyof ChallengeState): void;
  dispose(): void;
}

function emptyChallenge(): ChallengeState {
  return { spawned: false, crashed: false, shielded: false, conserved: false };
}

function updateChallengeFromFrame(
  current: ChallengeState,
  frame: FramePacket,
  events: readonly VisualEvent[],
): ChallengeState {
  let { spawned, crashed, shielded, conserved } = current;
  for (const ev of events) {
    const kind = getVisualEventKind(ev);
    if (kind === "MissionSpawned") spawned = true;
    else if (kind === "PodCrashed") crashed = true;
    else if (kind === "UnknownShieldRaised") shielded = true;
  }
  const snap = frame.snapshot;
  const stockSum = snap.stock_available + snap.stock_reserved + snap.stock_shipped;
  if (
    shielded &&
    snap.double_executions === 0 &&
    snap.violations.length === 0 &&
    snap.bank_total === INITIAL_BANK_TOTAL &&
    stockSum === INITIAL_TOTAL_STOCK
  ) {
    conserved = true;
  }
  if (
    spawned === current.spawned &&
    crashed === current.crashed &&
    shielded === current.shielded &&
    conserved === current.conserved
  ) {
    return current;
  }
  return { spawned, crashed, shielded, conserved };
}

export function createSimController(options: SimControllerOptions = {}): SimController {
  const hudThrottleMs = options.hudThrottleMs ?? DEFAULT_HUD_THROTTLE_MS;
  const baseTickMs = options.baseTickMs ?? DEFAULT_BASE_TICK_MS;
  const nowMs = options.nowMs ?? Date.now;
  const setTimeoutImpl = options.setTimeoutImpl ?? globalThis.setTimeout;
  const clearTimeoutImpl = options.clearTimeoutImpl ?? globalThis.clearTimeout;
  const makeWasmSource =
    options.createWasmSource ??
    ((scenario, seed) => createWasmSandboxSource({ initialScenario: scenario, initialSeed: seed }));
  const makeLiveSource = options.createLiveSource ?? (() => createLiveClusterSource());

  const hudListeners = new Set<() => void>();
  const rawListeners = new Set<(frame: FramePacket, events: VisualEvent[]) => void>();

  let state: HudSnapshot = {
    mode: options.initialMode ?? "wasm",
    scenario: options.initialScenario ?? "CommsBlackout",
    seed: options.initialSeed ?? 1,
    speed: options.initialSpeed ?? 1,
    paused: false,
    connected: false,
    backendAvailable: true,
    error: null,
    frame: null,
    liveStats: null,
    selectedWorkflowId: null,
    inspectedWorkflow: null,
    highlightedServiceId: null,
    statecharts: [],
    recentVisualEvents: [],
    challenge: emptyChallenge(),
    lastUpdatedMs: 0,
  };

  let activeSource: SimDataSource | null = null;
  let tickTimer: ReturnType<typeof setTimeout> | null = null;
  let hudFlushTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingHudEmit = false;
  let lastHudEmitMs = 0;
  let switchGen = 0;
  let disposed = false;

  const clearTickTimer = (): void => {
    if (tickTimer !== null) {
      clearTimeoutImpl(tickTimer);
      tickTimer = null;
    }
  };

  const clearHudTimer = (): void => {
    if (hudFlushTimer !== null) {
      clearTimeoutImpl(hudFlushTimer);
      hudFlushTimer = null;
    }
    pendingHudEmit = false;
  };

  const notifyHud = (): void => {
    clearHudTimer();
    lastHudEmitMs = nowMs();
    state = { ...state, lastUpdatedMs: lastHudEmitMs };
    for (const cb of hudListeners) cb();
  };

  const scheduleHudEmit = (immediate: boolean): void => {
    if (disposed) return;
    if (immediate) {
      notifyHud();
      return;
    }
    const elapsed = nowMs() - lastHudEmitMs;
    if (elapsed >= hudThrottleMs) {
      notifyHud();
      return;
    }
    pendingHudEmit = true;
    if (hudFlushTimer === null) {
      const waitMs = Math.max(1, hudThrottleMs - elapsed);
      hudFlushTimer = setTimeoutImpl(() => {
        hudFlushTimer = null;
        if (pendingHudEmit && !disposed) {
          notifyHud();
        }
      }, waitMs);
    }
  };

  const scheduleNextWasmTick = (gen: number): void => {
    clearTickTimer();
    if (disposed || gen !== switchGen || state.mode !== "wasm" || state.paused || !activeSource) {
      return;
    }
    const delayMs = Math.max(40, Math.round(baseTickMs / state.speed));
    tickTimer = setTimeoutImpl(() => {
      tickTimer = null;
      if (disposed || gen !== switchGen || state.mode !== "wasm" || state.paused || !activeSource) {
        return;
      }
      const src = activeSource;
      void src
        .step()
        .catch((err) => {
          if (disposed || gen !== switchGen) return;
          state = {
            ...state,
            connected: false,
            error: err instanceof Error ? err.message : String(err),
          };
          scheduleHudEmit(true);
        })
        .finally(() => {
          scheduleNextWasmTick(gen);
        });
    }, delayMs);
  };

  const applyFrame = (frame: FramePacket, status?: SourceStatus, forceImmediate = false): void => {
    const events = Array.isArray(frame.events) ? frame.events : [];
    const nextEvents = frame.cursor_reset
      ? events.slice(-MAX_RECENT_VISUAL_EVENTS)
      : [...state.recentVisualEvents, ...events].slice(-MAX_RECENT_VISUAL_EVENTS);

    const hasViolation = frame.snapshot.violations.length > 0;
    state = {
      ...state,
      frame,
      connected: status?.connected ?? true,
      backendAvailable: status?.backendAvailable ?? state.backendAvailable,
      error: status?.error ?? null,
      liveStats: status && "liveStats" in status ? (status.liveStats ?? null) : state.liveStats,
      recentVisualEvents: nextEvents,
      challenge: updateChallengeFromFrame(state.challenge, frame, events),
    };

    for (const cb of rawListeners) cb(frame, events);
    scheduleHudEmit(forceImmediate || hasViolation);
  };

  const applyStatus = (status: SourceStatus): void => {
    state = {
      ...state,
      connected: status.connected,
      backendAvailable: status.backendAvailable,
      error: status.error,
      liveStats: "liveStats" in status ? (status.liveStats ?? state.liveStats) : state.liveStats,
    };
    scheduleHudEmit(true);
  };

  const stopActiveSource = (): void => {
    clearTickTimer();
    const prev = activeSource;
    activeSource = null;
    if (prev) {
      prev.stop();
    }
  };

  const startMode = async (mode: SimMode): Promise<void> => {
    if (disposed) return;
    const gen = ++switchGen;

    // Always stop the previous source cleanly before starting the next.
    stopActiveSource();

    state = {
      ...state,
      mode,
      connected: false,
      backendAvailable: true,
      error: null,
      frame: null,
      liveStats: null,
      selectedWorkflowId: null,
      inspectedWorkflow: null,
      recentVisualEvents: [],
    };
    scheduleHudEmit(true);

    const source = mode === "live" ? makeLiveSource() : makeWasmSource(state.scenario, state.seed);
    activeSource = source;

    await source.start(
      (frame, status) => {
        if (disposed || gen !== switchGen || activeSource !== source) return;
        applyFrame(frame, status, false);
      },
      (status) => {
        if (disposed || gen !== switchGen || activeSource !== source) return;
        applyStatus(status);
      },
    );

    if (disposed || gen !== switchGen || activeSource !== source) {
      source.stop();
      return;
    }

    try {
      const charts = await source.getStatecharts();
      if (!disposed && gen === switchGen && charts.length > 0) {
        state = { ...state, statecharts: charts };
        scheduleHudEmit(true);
      }
    } catch {
      // Non-fatal: statecharts drawer degrades gracefully if unreachable.
    }

    if (mode === "wasm") {
      scheduleNextWasmTick(gen);
    }
  };

  return {
    async start() {
      await startMode(state.mode);
    },

    subscribeHud(cb) {
      hudListeners.add(cb);
      return () => {
        hudListeners.delete(cb);
      };
    },

    getHudSnapshot() {
      return state;
    },

    subscribeRawFrame(cb) {
      rawListeners.add(cb);
      return () => {
        rawListeners.delete(cb);
      };
    },

    async setMode(mode) {
      if (disposed) return;
      if (state.mode === mode && activeSource) return;
      await startMode(mode);
    },

    async setScenario(scenario, seed) {
      if (disposed) return;
      const nextSeed = seed ?? state.seed;
      state = {
        ...state,
        scenario,
        seed: nextSeed,
        selectedWorkflowId: null,
        inspectedWorkflow: null,
        recentVisualEvents: [],
        challenge: emptyChallenge(),
      };
      scheduleHudEmit(true);
      if (activeSource) {
        const gen = switchGen;
        try {
          await activeSource.setScenario(scenario, nextSeed);
          if (!disposed && gen === switchGen) {
            scheduleHudEmit(true);
          }
        } catch (err) {
          if (!disposed && gen === switchGen) {
            state = { ...state, error: err instanceof Error ? err.message : String(err) };
            scheduleHudEmit(true);
          }
        }
      }
    },

    setSpeed(speed) {
      if (disposed) return;
      state = { ...state, speed };
      scheduleHudEmit(true);
      if (state.mode === "wasm" && !state.paused) {
        scheduleNextWasmTick(switchGen);
      }
    },

    setPaused(paused) {
      if (disposed) return;
      state = { ...state, paused };
      scheduleHudEmit(true);
      if (paused) {
        clearTickTimer();
      } else if (state.mode === "wasm") {
        scheduleNextWasmTick(switchGen);
      }
    },

    async triggerAction(action) {
      if (disposed || !activeSource) return false;
      const gen = switchGen;
      try {
        const res = await activeSource.triggerAction(action);
        if (!disposed && gen === switchGen) {
          scheduleHudEmit(true);
        }
        return res !== null;
      } catch (err) {
        if (!disposed && gen === switchGen) {
          state = { ...state, error: err instanceof Error ? err.message : String(err) };
          scheduleHudEmit(true);
        }
        return false;
      }
    },

    async inspectWorkflow(workflowId) {
      if (disposed || !activeSource) return;
      const gen = switchGen;
      state = { ...state, selectedWorkflowId: workflowId };
      scheduleHudEmit(true);
      try {
        const detail: WorkflowInspectDetail | null = await activeSource.inspectWorkflow(workflowId);
        if (!disposed && gen === switchGen && state.selectedWorkflowId === workflowId) {
          state = { ...state, inspectedWorkflow: detail };
          scheduleHudEmit(true);
        }
      } catch (err) {
        if (!disposed && gen === switchGen) {
          state = { ...state, error: err instanceof Error ? err.message : String(err) };
          scheduleHudEmit(true);
        }
      }
    },

    clearSelection() {
      if (disposed) return;
      state = { ...state, selectedWorkflowId: null, inspectedWorkflow: null };
      scheduleHudEmit(true);
    },

    highlightService(serviceId) {
      if (disposed) return;
      state = { ...state, highlightedServiceId: serviceId };
      scheduleHudEmit(true);
    },

    markChallenge(step) {
      if (disposed || state.challenge[step]) return;
      state = { ...state, challenge: { ...state.challenge, [step]: true } };
      scheduleHudEmit(true);
    },

    stop() {
      switchGen += 1;
      stopActiveSource();
      clearHudTimer();
    },

    dispose() {
      disposed = true;
      switchGen += 1;
      stopActiveSource();
      clearHudTimer();
      hudListeners.clear();
      rawListeners.clear();
    },
  };
}
