"use client";

import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useHydrated } from "vessel-react";
import {
  getVisualEventKind,
  type ScenarioId,
  type SimAction,
  type SimMode,
  type SimSpeed,
} from "../../engine/contracts.ts";
import { createWasmSandboxSource, type SimDataSource } from "../../engine/dataSource.ts";
import { createSimController } from "../../engine/simController.ts";
import { RELAY_PODS } from "../../scene/coordinates.ts";
import type { NarrativeTone, QualityMode } from "../../scene/SimViewport.ts";
import { ErrorBoundary } from "../../ui/ErrorBoundary.tsx";
import { ChallengeChecklist, type ChecklistSteps } from "./ChallengeChecklist.tsx";
import { ClusterRibbon } from "./ClusterRibbon.tsx";
import { ControlDeck } from "./ControlDeck.tsx";
import { LiveStreamFeed } from "./LiveStreamFeed.tsx";
import { StackInspector } from "./StackInspector.tsx";
import { useSimHud } from "./useSimHud.ts";
import type { ViewportCanvasHandle } from "./ViewportCanvas.tsx";
import styles from "./BattlefieldPlatform.module.css";

// The HUD and the data source can start while the browser loads Three.js.
const ViewportCanvas = lazy(async () => ({
  default: (await import("./ViewportCanvas.tsx")).ViewportCanvas,
}));

function BattlefieldInteractive({
  initialClusterOnline,
}: {
  initialClusterOnline: boolean;
}) {
  const viewportRef = useRef<ViewportCanvasHandle | null>(null);
  const spawnCounterRef = useRef(0);
  const podCursorRef = useRef(0);
  const endpointCursorRef = useRef(0);

  const [quality, setQuality] = useState<QualityMode>("balanced");
  const [fps, setFps] = useState(0);
  const [drawCalls, setDrawCalls] = useState(0);
  const [relayHeldCounts, setRelayHeldCounts] = useState<[number, number, number, number]>([0, 0, 0, 0]);
  const [lastStepMs, setLastStepMs] = useState<number | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [checklistDismissed, setChecklistDismissed] = useState(false);
  const [intermittentPower, setIntermittentPower] = useState(false);
  const [narrative, setNarrative] = useState<{ text: string; tone: NarrativeTone }>({
    text: "Follow messages from producer to hub, relay and destination. Select a relay to simulate an outage.",
    tone: "neutral",
  });
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [localSteps, setLocalSteps] = useState<ChecklistSteps>({
    killRelay: false,
    empCut: false,
    jamComms: false,
    inspectEnvelope: false,
  });

  const controller = useMemo(() => {
    const wrapTimedWasm = (scenario: ScenarioId, seed: number): SimDataSource => {
      const inner = createWasmSandboxSource({ initialScenario: scenario, initialSeed: seed });
      return {
        mode: inner.mode,
        start: (onFrame, onStatus) => inner.start(onFrame, onStatus),
        stop: () => inner.stop(),
        async step() {
          const t0 = performance.now();
          try {
            return await inner.step();
          } finally {
            setLastStepMs(performance.now() - t0);
          }
        },
        async setScenario(nextScenario, nextSeed) {
          const t0 = performance.now();
          try {
            return await inner.setScenario(nextScenario, nextSeed);
          } finally {
            setLastStepMs(performance.now() - t0);
          }
        },
        async triggerAction(action) {
          const t0 = performance.now();
          try {
            return await inner.triggerAction(action);
          } finally {
            setLastStepMs(performance.now() - t0);
          }
        },
        inspectWorkflow: (id) => inner.inspectWorkflow(id),
        getStatecharts: () => inner.getStatecharts(),
      };
    };

    return createSimController({
      initialMode: initialClusterOnline ? "live" : "wasm",
      initialScenario: "CommsBlackout",
      initialSeed: 1,
      initialSpeed: 1,
      createWasmSource: wrapTimedWasm,
    });
  }, [initialClusterOnline]);

  const hud = useSimHud(controller);

  // Frames arrive as often as every 83 ms. Sample all the rolling counters
  // together, leaving alarms, actions and event records on the immediate HUD.
  const readings = useMemo(() => ({ hud, fps, drawCalls, lastStepMs }), [hud, fps, drawCalls, lastStepMs]);
  const [sample, setSample] = useState(readings);
  const counters = hud.paused || !hud.connected || hud.mode !== sample.hud.mode ||
    hud.scenario !== sample.hud.scenario || hud.seed !== sample.hud.seed ? hud : sample.hud;
  const refreshCounters = useEffectEvent(() => setSample(readings));
  useEffect(() => {
    refreshCounters();
    const timer = window.setInterval(refreshCounters, 600);
    return () => window.clearInterval(timer);
  }, [hud.mode, hud.scenario, hud.seed, hud.connected, hud.paused]);

  useEffect(() => {
    void controller.start();
    return () => {
      // Stop active source/timers without permanently bricking the controller across React 19 StrictMode remounts.
      controller.stop();
    };
  }, [controller]);

  // Keep ChallengeChecklist synced with real visual events emitted by WASM or live hub.
  useEffect(() => {
    let kill = false;
    let emp = false;
    let jam = false;
    for (const ev of hud.recentVisualEvents) {
      const kind = getVisualEventKind(ev);
      if (kind === "PodCrashed") kill = true;
      else if (kind === "VaultPowerCut") emp = true;
      else if (kind === "WebhookDelivered") {
        const dup = (ev as { WebhookDelivered: { duplicate: boolean } }).WebhookDelivered.duplicate;
        if (dup) jam = true;
      }
    }
    const inspected = hud.inspectedWorkflow !== null;
    if (kill || emp || jam || inspected || hud.challenge.crashed) {
      setLocalSteps((prev) => {
        const next: ChecklistSteps = {
          killRelay: prev.killRelay || kill || hud.challenge.crashed,
          empCut: prev.empCut || emp,
          jamComms: prev.jamComms || jam,
          inspectEnvelope: prev.inspectEnvelope || inspected,
        };
        if (
          next.killRelay === prev.killRelay &&
          next.empCut === prev.empCut &&
          next.jamComms === prev.jamComms &&
          next.inspectEnvelope === prev.inspectEnvelope
        ) {
          return prev;
        }
        return next;
      });
    }
  }, [hud.challenge.crashed, hud.inspectedWorkflow, hud.recentVisualEvents]);

  // Escape closes the slide-over Stack Inspector.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setInspectorOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const runAction = useCallback(
    async (tag: string, action: SimAction): Promise<boolean> => {
      setBusyAction(tag);
      try {
        const ok = await controller.triggerAction(action);
        if (ok) {
          if (action.kind === "crash_pod") {
            setLocalSteps((prev) => (prev.killRelay ? prev : { ...prev, killRelay: true }));
          } else if (action.kind === "power_cut") {
            setLocalSteps((prev) => (prev.empCut ? prev : { ...prev, empCut: true }));
          } else if (action.kind === "dup_webhook") {
            setLocalSteps((prev) => (prev.jamComms ? prev : { ...prev, jamComms: true }));
          }
        }
        return ok;
      } finally {
        setBusyAction(null);
      }
    },
    [controller],
  );

  // Real Blood Intermittent Power loop (~8s) issuing real power_cut / queue_outage actions.
  useEffect(() => {
    if (!intermittentPower) return;
    let cancelled = false;
    const triggerRealBrownout = () => {
      if (cancelled) return;
      void controller.triggerAction({ kind: "power_cut" }).then((ok) => {
        if (ok && !cancelled) {
          viewportRef.current?.triggerEmpStrike();
          setLocalSteps((prev) => (prev.empCut ? prev : { ...prev, empCut: true }));
        }
      });
    };
    const timer = globalThis.setInterval(triggerRealBrownout, 8_000);
    return () => {
      cancelled = true;
      globalThis.clearInterval(timer);
    };
  }, [controller, intermittentPower]);

  const handleModeChange = useCallback(
    (nextMode: SimMode) => {
      setIntermittentPower(false);
      viewportRef.current?.setIntermittentPower(false);
      viewportRef.current?.clearVisuals();
      setRelayHeldCounts([0, 0, 0, 0]);
      setLastStepMs(null);
      void controller.setMode(nextMode);
    },
    [controller],
  );

  const handleScenarioChange = useCallback(
    (scenario: ScenarioId, seed?: number) => {
      viewportRef.current?.clearVisuals();
      void controller.setScenario(scenario, seed);
    },
    [controller],
  );

  const handleSpeedChange = useCallback(
    (speed: SimSpeed) => {
      controller.setSpeed(speed);
    },
    [controller],
  );

  const handleTogglePause = useCallback(() => {
    controller.setPaused(!controller.getHudSnapshot().paused);
  }, [controller]);

  const triggerRelayAttack = useCallback(
    async (podIdx: number) => {
      const idx = ((podIdx % 4) + 4) % 4;
      const mode = controller.getHudSnapshot().mode;
      const queue = RELAY_PODS[idx].queue;
      if (mode === "live") {
        // Pause that exact relay's real queue in Blood + dispatch targeted crash_worker.
        const jamOk = await runAction("crash", { kind: "comms_jam", queue });
        if (!jamOk) return;
        viewportRef.current?.triggerStrikeRelay(idx);
        setLocalSteps((prev) => (prev.killRelay ? prev : { ...prev, killRelay: true }));
        void runAction("crash-worker", {
          kind: "crash_pod",
          podIdx: idx,
          workerTarget: idx === 1 ? "worker-beta" : "worker-alpha",
        });
      } else {
        const ok = await runAction("crash", { kind: "crash_pod", podIdx: idx });
        if (ok) {
          viewportRef.current?.triggerStrikeRelay(idx);
        }
      }
    },
    [controller, runAction],
  );

  const triggerEndpointAttack = useCallback(
    async (consumerIdx: number) => {
      const idx = ((consumerIdx % 4) + 4) % 4;
      const mode = controller.getHudSnapshot().mode;
      const queue = RELAY_PODS[idx].queue;
      const ok = await runAction(
        "endpoint",
        mode === "live"
          ? { kind: "comms_jam", queue }
          : { kind: "toggle_queue", queue, paused: true },
      );
      if (ok) {
        viewportRef.current?.triggerAttackEndpoint(idx);
      }
    },
    [controller, runAction],
  );

  const handleResumeQueueAt = useCallback(
    (idx: number) => {
      const safeIdx = ((idx % 4) + 4) % 4;
      void runAction("resume", {
        kind: "toggle_queue",
        queue: RELAY_PODS[safeIdx].queue,
        paused: false,
      });
    },
    [runAction],
  );

  const handleStrikeRelay = useCallback(() => {
    const podIdx = podCursorRef.current % 4;
    podCursorRef.current += 1;
    void triggerRelayAttack(podIdx);
  }, [triggerRelayAttack]);

  const handleAttackEndpoint = useCallback(() => {
    const consumerIdx = endpointCursorRef.current % 4;
    endpointCursorRef.current += 1;
    void triggerEndpointAttack(consumerIdx);
  }, [triggerEndpointAttack]);

  const handleEmpCut = useCallback(() => {
    void runAction("emp", { kind: "power_cut" }).then((ok) => {
      if (ok) {
        viewportRef.current?.triggerEmpStrike();
      }
    });
  }, [runAction]);

  const handleToggleIntermittentPower = useCallback(() => {
    setIntermittentPower((prev) => {
      const next = !prev;
      viewportRef.current?.setIntermittentPower(next);
      return next;
    });
  }, []);

  const handleJamComms = useCallback(() => {
    void runAction("jam", { kind: "dup_webhook" }).then((ok) => {
      if (ok) {
        viewportRef.current?.triggerEwJam();
      }
    });
  }, [runAction]);

  const handleSpawnMission = useCallback(() => {
    const familyIdx = spawnCounterRef.current % 4;
    spawnCounterRef.current += 1;
    void runAction("spawn", { kind: "spawn_mission", familyIdx });
  }, [runAction]);

  const handleHighlightService = useCallback(
    (serviceId: string | null) => {
      viewportRef.current?.highlightLandmark(serviceId);
      controller.highlightService(serviceId);
    },
    [controller],
  );

  const handleResetCamera = useCallback(() => {
    viewportRef.current?.resetCamera();
  }, []);

  const handleToggleQuality = useCallback(() => {
    setQuality((prev) => {
      const next: QualityMode = prev === "balanced" ? "ultra" : "balanced";
      viewportRef.current?.setQuality(next);
      return next;
    });
  }, []);

  const handleSelectMission = useCallback(
    (workflowId: string) => {
      setInspectorOpen(true);
      void controller.inspectWorkflow(workflowId);
    },
    [controller],
  );

  const handleClickPod = useCallback(
    (podIdx: number) => {
      void triggerRelayAttack(podIdx);
    },
    [triggerRelayAttack],
  );

  const handleClickConsumer = useCallback(
    (consumerIdx: number) => {
      void triggerEndpointAttack(consumerIdx);
    },
    [triggerEndpointAttack],
  );

  const handleClickVault = useCallback(() => {
    void runAction("vault-emp", { kind: "power_cut" }).then((ok) => {
      if (ok) {
        viewportRef.current?.triggerEmpStrike();
      }
    });
  }, [runAction]);

  const handleHeldCounts = useCallback((counts: [number, number, number, number]) => {
    setRelayHeldCounts(counts);
  }, []);

  const handleTelemetry = useCallback((nextFps: number, nextDrawCalls: number) => {
    setFps(nextFps);
    setDrawCalls(nextDrawCalls);
  }, []);

  const handleNarrative = useCallback((text: string, tone: NarrativeTone) => {
    setNarrative((prev) => (prev.text === text && prev.tone === tone ? prev : { text, tone }));
  }, []);

  const handleOpenInspector = useCallback(() => {
    setInspectorOpen(true);
    const snap = controller.getHudSnapshot();
    if (!snap.selectedWorkflowId && snap.frame && snap.frame.missions.length > 0) {
      void controller.inspectWorkflow(snap.frame.missions[0].workflow_id);
    }
  }, [controller]);

  const handleInspectorAction = useCallback(
    (action: SimAction) => {
      void runAction("inspector", action).then(() => {
        const wfId = controller.getHudSnapshot().selectedWorkflowId;
        if (wfId) void controller.inspectWorkflow(wfId);
      });
    },
    [controller, runAction],
  );

  return (
    <section className={styles.stage} aria-label="Flatline workflow network">
      <ErrorBoundary fallbackTitle="3D viewport unavailable">
        <Suspense fallback={<div className={styles.ssrBackdrop} role="status">Loading 3D view…</div>}>
          <ViewportCanvas
            controller={controller}
            viewportRef={viewportRef}
            initialQuality={quality}
            onClickPod={handleClickPod}
            onClickResumePod={handleResumeQueueAt}
            onClickVault={handleClickVault}
            onClickConsumer={handleClickConsumer}
            onClickResumeConsumer={handleResumeQueueAt}
            onSelectMission={handleSelectMission}
            onTelemetry={handleTelemetry}
            onHeldCounts={handleHeldCounts}
            onNarrative={handleNarrative}
          />
        </Suspense>
      </ErrorBoundary>

      <ClusterRibbon hud={hud} counters={counters} onHighlightService={handleHighlightService} />

      <div className={styles.leftOverlayStack}>
        <div className={styles.cornerBrand} aria-live="polite">
          <div className={styles.cornerHeader}>
            <p className={styles.cornerTitle}>FLATLINE</p>
            <p className={styles.cornerHint}>Select a node to test</p>
          </div>
          <div className={styles.legendRow} aria-label="Pathway visual legend">
            <span className={styles.legendItem}>
              <span className={styles.legendDot} aria-hidden="true">●</span>
              <span>Data Packet</span>
            </span>
            <span className={styles.legendItem}>
              <span className={styles.legendActive} aria-hidden="true">━━</span>
              <span>Active Pathway</span>
            </span>
            <span className={styles.legendItem}>
              <span className={styles.legendHeld} aria-hidden="true">━━</span>
              <span>Offline / Held</span>
            </span>
            <span className={styles.legendItem}>
              <span className={styles.legendRecovered} aria-hidden="true">━━</span>
              <span>Recovered</span>
            </span>
          </div>
          <p className={`${styles.narrativeBanner} ${styles[`narrative_${narrative.tone}`]}`}>
            {narrative.text}
          </p>
        </div>
      </div>

      {!inspectorOpen && (
        <div className={styles.rightOverlayStack}>
          <ChallengeChecklist
            steps={localSteps}
            dismissed={checklistDismissed}
            onDismiss={() => setChecklistDismissed(true)}
            onReopen={() => setChecklistDismissed(false)}
          />
        </div>
      )}

      {hud.error && (
        <div className={styles.errorToast} role="status">
          <span>{hud.error}</span>
          {hud.mode === "live" && (
            <button
              type="button"
              className={styles.toastBtn}
              onClick={() => handleModeChange("wasm")}
            >
              Switch to WASM Sandbox
            </button>
          )}
        </div>
      )}

      <LiveStreamFeed
        hud={hud}
        counters={counters}
        relayHeldCounts={relayHeldCounts}
        pausedQueues={hud.frame?.paused_queues ?? []}
        onInspectWorkflow={handleSelectMission}
      />

      <ControlDeck
        hud={hud}
        quality={quality}
        fps={sample.fps}
        drawCalls={sample.drawCalls}
        lastStepMs={sample.lastStepMs}
        busyAction={busyAction}
        intermittentPower={intermittentPower}
        onModeChange={handleModeChange}
        onScenarioChange={handleScenarioChange}
        onSpeedChange={handleSpeedChange}
        onTogglePause={handleTogglePause}
        onStrikeRelay={handleStrikeRelay}
        onAttackEndpoint={handleAttackEndpoint}
        onEmpCut={handleEmpCut}
        onToggleIntermittentPower={handleToggleIntermittentPower}
        onJamComms={handleJamComms}
        onSpawnMission={handleSpawnMission}
        onResetCamera={handleResetCamera}
        onToggleQuality={handleToggleQuality}
        onOpenInspector={handleOpenInspector}
      />

      <StackInspector
        open={inspectorOpen}
        counters={counters}
        hud={hud}
        onClose={() => setInspectorOpen(false)}
        onSelectWorkflow={handleSelectMission}
        onAction={handleInspectorAction}
      />
    </section>
  );
}

export function BattlefieldLoading({ online }: { online?: boolean }) {
  const status = online === undefined
    ? "Checking live cluster…"
    : online ? "Live Cluster Online" : "Private WASM Sandbox Ready";
  return (
    <section className={styles.stage} aria-label="Flatline workflow network">
      <div className={styles.ssrBackdrop}>
        <div className={styles.ssrCard}>
          <div className={styles.ssrEyebrow}>{status}</div>
          <p className={styles.ssrTitle}>Crash-resilient durable workflows, visualized.</p>
          <p className={styles.ssrSub}>Loading the interactive simulation…</p>
          <noscript>Enable JavaScript for the simulation or <a href="/docs">read the documentation</a>.</noscript>
        </div>
      </div>
    </section>
  );
}

export function BattlefieldPlatform({ initialClusterOnline }: { initialClusterOnline: boolean }) {
  const hydrated = useHydrated();
  if (!hydrated) return <BattlefieldLoading online={initialClusterOnline} />;

  return (
    <ErrorBoundary fallbackTitle="Workflow network temporarily unavailable">
      <BattlefieldInteractive initialClusterOnline={initialClusterOnline} />
    </ErrorBoundary>
  );
}
