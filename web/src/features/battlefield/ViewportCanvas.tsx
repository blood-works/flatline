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
      <div role="alert" className="viewport-error">
        <div>
          <h2>3D view unavailable</h2>
          <p>You can still run the simulation, test a fault and inspect a workflow.</p>
          <details><summary>WebGL error</summary><code>{webglError}</code></details>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={hostRef}
      aria-label="Interactive 3D Flatline workflow network"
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
