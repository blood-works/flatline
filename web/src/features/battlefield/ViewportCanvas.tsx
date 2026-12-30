"use client";

import { memo, useEffect, useImperativeHandle, useRef, useState, type RefObject } from "react";
import type { FramePacket } from "../../engine/contracts.ts";
import type { SimController } from "../../engine/simController.ts";
import { SimViewport, type NarrativeTone, type QualityMode } from "../../scene/SimViewport.ts";

export interface ViewportCanvasHandle {
  highlightLandmark(serviceId: string | null): void;
  setQuality(mode: QualityMode): void;
  resetCamera(): void;
  clearVisuals(): void;
  triggerStrikeRelay(podIdx: number): void;
  triggerAttackEndpoint(consumerIdx: number): void;
  triggerEmpStrike(holdSec?: number): void;
  triggerEwJam(): void;
  repairRelay(podIdx: number): void;
  repairEndpoint(consumerIdx: number): void;
  setIntermittentPower(enabled: boolean): void;
  isRelayOffline(podIdx: number): boolean;
  isEndpointOffline(consumerIdx: number): boolean;
}

export interface ViewportCanvasProps {
  controller: SimController;
  viewportRef: RefObject<ViewportCanvasHandle | null>;
  initialQuality: QualityMode;
  onClickPod: (podIdx: number) => void;
  onClickResumePod?: (podIdx: number) => void;
  onClickVault: () => void;
  onClickConsumer?: (consumerIdx: number) => void;
  onClickResumeConsumer?: (consumerIdx: number) => void;
  onSelectMission: (workflowId: string) => void;
  onTelemetry: (fps: number, drawCalls: number) => void;
  onHeldCounts?: (counts: [number, number, number, number]) => void;
  onNarrative?: (text: string, tone: NarrativeTone) => void;
}

function ViewportCanvasInner({
  controller,
  viewportRef,
  initialQuality,
  onClickPod,
  onClickResumePod,
  onClickVault,
  onClickConsumer,
  onClickResumeConsumer,
  onSelectMission,
  onTelemetry,
  onHeldCounts,
  onNarrative,
}: ViewportCanvasProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<SimViewport | null>(null);
  const [webglError, setWebglError] = useState<string | null>(null);

  const cbRef = useRef({
    onClickPod,
    onClickResumePod,
    onClickVault,
    onClickConsumer,
    onClickResumeConsumer,
    onSelectMission,
    onTelemetry,
    onHeldCounts,
    onNarrative,
  });
  cbRef.current = {
    onClickPod,
    onClickResumePod,
    onClickVault,
    onClickConsumer,
    onClickResumeConsumer,
    onSelectMission,
    onTelemetry,
    onHeldCounts,
    onNarrative,
  };

  const initialQualityRef = useRef<QualityMode>(initialQuality);

  useImperativeHandle(
    viewportRef,
    () => ({
      highlightLandmark(serviceId) {
        engineRef.current?.highlightLandmark(serviceId);
      },
      setQuality(mode) {
        engineRef.current?.setQuality(mode);
      },
      resetCamera() {
        engineRef.current?.resetCamera();
      },
      clearVisuals() {
        engineRef.current?.clearVisuals();
      },
      triggerStrikeRelay(podIdx) {
        engineRef.current?.triggerStrikeRelay(podIdx);
      },
      triggerAttackEndpoint(consumerIdx) {
        engineRef.current?.triggerAttackEndpoint(consumerIdx);
      },
      triggerEmpStrike(holdSec) {
        engineRef.current?.triggerEmpStrike(holdSec);
      },
      triggerEwJam() {
        engineRef.current?.triggerEwJam();
      },
      repairRelay(podIdx) {
        engineRef.current?.repairRelay(podIdx);
      },
      repairEndpoint(consumerIdx) {
        engineRef.current?.repairEndpoint(consumerIdx);
      },
      setIntermittentPower(enabled) {
        engineRef.current?.setIntermittentPower(enabled);
      },
      isRelayOffline(podIdx) {
        return engineRef.current?.isRelayOffline(podIdx) ?? false;
      },
      isEndpointOffline(consumerIdx) {
        return engineRef.current?.isEndpointOffline(consumerIdx) ?? false;
      },
    }),
    [],
  );

  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;

    let viewport: SimViewport;
    try {
      viewport = new SimViewport(container, {
        onClickPod(idx) {
          cbRef.current.onClickPod(idx);
        },
        onClickResumePod(idx) {
          cbRef.current.onClickResumePod?.(idx);
        },
        onClickVault() {
          cbRef.current.onClickVault();
        },
        onClickConsumer(idx) {
          cbRef.current.onClickConsumer?.(idx);
        },
        onClickResumeConsumer(idx) {
          cbRef.current.onClickResumeConsumer?.(idx);
        },
        onSelectMission(workflowId) {
          cbRef.current.onSelectMission(workflowId);
        },
        onTelemetry(fps, drawCalls) {
          cbRef.current.onTelemetry(fps, drawCalls);
        },
        onHeldCounts(counts) {
          cbRef.current.onHeldCounts?.(counts);
        },
        onNarrative(text, tone) {
          cbRef.current.onNarrative?.(text, tone);
        },
      });
    } catch (err) {
      setWebglError(err instanceof Error ? err.message : "WebGL2 context could not be created.");
      return;
    }

    viewport.setQuality(initialQualityRef.current);
    engineRef.current = viewport;

    // Seed with the latest frame if the controller already emitted one before mount.
    const existing = controller.getHudSnapshot().frame;
    if (existing) {
      viewport.ingestFrame(existing);
    }

    // Imperative 120Hz frame subscription — zero React re-renders per tick or animation frame.
    const unsubscribe = controller.subscribeRawFrame((frame: FramePacket) => {
      viewport.ingestFrame(frame);
    });

    return () => {
      unsubscribe();
      viewport.dispose();
      engineRef.current = null;
    };
  }, [controller]);

  if (webglError) {
    return (
      <div
        role="alert"
        style={{
          position: "absolute",
          inset: 0,
          display: "grid",
          placeItems: "center",
          padding: "2rem",
          background:
            "radial-gradient(900px 480px at 50% 42%, rgba(34,211,238,0.12), transparent 65%), #05080f",
          color: "#cbd5e1",
          textAlign: "center",
        }}
      >
        <div
          style={{
            maxWidth: "460px",
            padding: "1.5rem",
            borderRadius: "12px",
            border: "1px solid rgba(245, 158, 11, 0.36)",
            background: "rgba(6, 11, 20, 0.88)",
            backdropFilter: "blur(12px)",
          }}
        >
          <p
            style={{
              margin: "0 0 0.5rem",
              fontFamily: "var(--font-mono)",
              fontSize: "0.75rem",
              letterSpacing: "0.1em",
              textTransform: "uppercase",
              color: "#fcd34d",
            }}
          >
            WebGL2 Viewport Unavailable
          </p>
          <p style={{ margin: "0 0 0.75rem", fontSize: "0.95rem", color: "#e6edf7" }}>
            Your browser or GPU driver could not initialize the 3D battlefield canvas. Live HUD
            controls, chaos injection, and the Stack Inspector remain fully operational.
          </p>
          <p
            style={{
              margin: 0,
              fontFamily: "var(--font-mono)",
              fontSize: "0.78rem",
              color: "#94a3b8",
            }}
          >
            {webglError}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={hostRef}
      aria-label="Interactive 3D Flatline battlefield simulation"
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        overflow: "hidden",
      }}
    />
  );
}

export const ViewportCanvas = memo(ViewportCanvasInner);
