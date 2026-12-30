"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import type { NarrativeTone, QualityMode } from "../../scene/SimViewport.ts";
import { ErrorBoundary } from "../../ui/ErrorBoundary.tsx";
import { ChallengeChecklist, type ChecklistSteps } from "./ChallengeChecklist.tsx";
import { ClusterRibbon } from "./ClusterRibbon.tsx";
import { ControlDeck } from "./ControlDeck.tsx";
import { LiveStreamFeed } from "./LiveStreamFeed.tsx";
import { StackInspector } from "./StackInspector.tsx";
import { useSimHud } from "./useSimHud.ts";
import { ViewportCanvas, type ViewportCanvasHandle } from "./ViewportCanvas.tsx";
import styles from "./BattlefieldPlatform.module.css";

export interface BattlefieldPlatformProps {
  initialClusterOnline: boolean;
  initialStoreBackend: string | null;
}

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
  const [lastStepMs, setLastStepMs] = useState<number | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [checklistDismissed, setChecklistDismissed] = useState(false);
  const [intermittentPower, setIntermittentPower] = useState(false);
  const [narrative, setNarrative] = useState<{ text: string; tone: NarrativeTone }>({
    text: "Messages flow Comms → Hub → Relay → Data Centre — click any node to test an attack",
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
    async (tag: string, action: SimAction) => {
      setBusyAction(tag);
      try {
        await controller.triggerAction(action);
        if (action.kind === "crash_pod") {
          setLocalSteps((prev) => (prev.killRelay ? prev : { ...prev, killRelay: true }));
        } else if (action.kind === "power_cut") {
          setLocalSteps((prev) => (prev.empCut ? prev : { ...prev, empCut: true }));
        } else if (action.kind === "dup_webhook") {
          setLocalSteps((prev) => (prev.jamComms ? prev : { ...prev, jamComms: true }));
        }
      } finally {
        setBusyAction(null);
      }
    },
    [controller],
  );

  const handleModeChange = useCallback(
    (nextMode: SimMode) => {
      viewportRef.current?.clearVisuals();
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

  const handleStrikeRelay = useCallback(() => {
    const podIdx = podCursorRef.current % 2;
    podCursorRef.current += 1;
    viewportRef.current?.triggerStrikeRelay(podIdx);
    void runAction("crash", {
      kind: "crash_pod",
      podIdx,
      workerTarget: podIdx === 0 ? "worker-alpha" : "worker-beta",
    });
  }, [runAction]);

  const handleAttackEndpoint = useCallback(() => {
    const consumerIdx = endpointCursorRef.current % 4;
    endpointCursorRef.current += 1;
    viewportRef.current?.triggerAttackEndpoint(consumerIdx);
  }, []);

  const handleEmpCut = useCallback(() => {
    viewportRef.current?.triggerEmpStrike();
    void runAction("emp", { kind: "power_cut" });
  }, [runAction]);

  const handleToggleIntermittentPower = useCallback(() => {
    setIntermittentPower((prev) => {
      const next = !prev;
      viewportRef.current?.setIntermittentPower(next);
      return next;
    });
  }, []);

  const handleJamComms = useCallback(() => {
    viewportRef.current?.triggerEwJam();
    void runAction("jam", { kind: "dup_webhook" });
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
      viewportRef.current?.triggerStrikeRelay(podIdx);
      void runAction("crash-pod", {
        kind: "crash_pod",
        podIdx,
        workerTarget: podIdx === 1 ? "worker-beta" : "worker-alpha",
      });
    },
    [runAction],
  );

  const handleClickConsumer = useCallback((consumerIdx: number) => {
    viewportRef.current?.triggerAttackEndpoint(consumerIdx);
  }, []);

  const handleClickVault = useCallback(() => {
    viewportRef.current?.triggerEmpStrike();
    void runAction("vault-emp", { kind: "power_cut" });
  }, [runAction]);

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
    <section className={styles.stage} aria-label="Flatline 3D Tactical C2 Battlefield">
      <ViewportCanvas
        controller={controller}
        viewportRef={viewportRef}
        initialQuality={quality}
        onClickPod={handleClickPod}
        onClickVault={handleClickVault}
        onClickConsumer={handleClickConsumer}
        onSelectMission={handleSelectMission}
        onTelemetry={handleTelemetry}
        onNarrative={handleNarrative}
      />

      <ClusterRibbon hud={hud} onHighlightService={handleHighlightService} />

      <div className={styles.leftOverlayStack}>
        <div className={styles.cornerBrand} aria-live="polite">
          <div className={styles.cornerHeader}>
            <p className={styles.cornerTitle}>FLATLINE C2</p>
            <p className={styles.cornerHint}>Click node: attack/repair</p>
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
              <span>Recovered (0 Loss)</span>
            </span>
          </div>
          <p className={`${styles.narrativeBanner} ${styles[`narrative_${narrative.tone}`]}`}>
            {narrative.text}
          </p>
        </div>

        {!inspectorOpen && (
          <ChallengeChecklist
            steps={localSteps}
            dismissed={checklistDismissed}
            onDismiss={() => setChecklistDismissed(true)}
            onReopen={() => setChecklistDismissed(false)}
          />
        )}
      </div>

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

      <LiveStreamFeed hud={hud} onInspectWorkflow={handleSelectMission} />

      <ControlDeck
        hud={hud}
        quality={quality}
        fps={fps}
        drawCalls={drawCalls}
        lastStepMs={lastStepMs}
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
        hud={hud}
        onClose={() => setInspectorOpen(false)}
        onSelectWorkflow={handleSelectMission}
        onAction={handleInspectorAction}
      />
    </section>
  );
}

export function BattlefieldPlatform({
  initialClusterOnline,
  initialStoreBackend,
}: BattlefieldPlatformProps) {
  const hydrated = useHydrated();

  if (!hydrated) {
    return (
      <section className={styles.stage} aria-label="Flatline 3D Tactical C2 Battlefield">
        <div className={styles.ssrBackdrop}>
          <div className={styles.ssrCard}>
            <div className={styles.ssrEyebrow}>
              {initialClusterOnline
                ? `Live Cluster Online · ${initialStoreBackend ?? "durable store"}`
                : "Private WASM Sandbox Ready"}
            </div>
            <h1 className={styles.ssrTitle}>Crash-resilient durable workflows, visualized.</h1>
            <p className={styles.ssrSub}>
              Initializing WebGL2 topographic battlefield and freestanding Blood 0.0.28 simulation
              runtime…
            </p>
          </div>
        </div>
      </section>
    );
  }

  return (
    <ErrorBoundary fallbackTitle="3D Battlefield temporarily unavailable">
      <BattlefieldInteractive initialClusterOnline={initialClusterOnline} />
    </ErrorBoundary>
  );
}
