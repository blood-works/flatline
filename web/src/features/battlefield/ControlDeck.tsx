"use client";

import { useEffect, useState, type FormEvent } from "react";
import {
  SCENARIO_ORDER,
  type HudSnapshot,
  type ScenarioId,
  type SimMode,
  type SimSpeed,
} from "../../engine/contracts.ts";
import type { QualityMode } from "../../scene/SimViewport.ts";
import styles from "./ControlDeck.module.css";

const SCENARIO_LABELS: Readonly<Record<ScenarioId, string>> = {
  GreenGrid: "Green Grid",
  CommsBlackout: "Comms Blackout",
  EwStorm: "EW Storm",
  EmpPowerCut: "EMP Grid",
  Sandbox: "Sandbox",
};

const SPEED_OPTIONS: readonly SimSpeed[] = [0.25, 1, 2, 4, 8];

export interface ControlDeckProps {
  hud: HudSnapshot;
  quality: QualityMode;
  fps: number;
  drawCalls: number;
  lastStepMs: number | null;
  busyAction: string | null;
  onModeChange: (mode: SimMode) => void;
  onScenarioChange: (scenario: ScenarioId, seed?: number) => void;
  onSpeedChange: (speed: SimSpeed) => void;
  onTogglePause: () => void;
  onKillRelay: () => void;
  onEmpCut: () => void;
  onJamComms: () => void;
  onSpawnMission: () => void;
  onResetCamera: () => void;
  onToggleQuality: () => void;
  onOpenInspector: () => void;
}

export function ControlDeck({
  hud,
  quality,
  fps,
  drawCalls,
  lastStepMs,
  busyAction,
  onModeChange,
  onScenarioChange,
  onSpeedChange,
  onTogglePause,
  onKillRelay,
  onEmpCut,
  onJamComms,
  onSpawnMission,
  onResetCamera,
  onToggleQuality,
  onOpenInspector,
}: ControlDeckProps) {
  const [seedDraft, setSeedDraft] = useState(String(hud.seed));
  const isWasm = hud.mode === "wasm";

  useEffect(() => {
    setSeedDraft(String(hud.seed));
  }, [hud.seed]);

  const handleSeedSubmit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = Number.parseInt(seedDraft, 10);
    if (Number.isFinite(parsed) && parsed >= 0) {
      onScenarioChange(hud.scenario, parsed);
    }
  };

  return (
    <div className={styles.deck} role="toolbar" aria-label="Simulation controls and sabotage deck">
      {/* Mode Switch */}
      <div className={styles.group}>
        <div className={styles.modeSwitch} role="group" aria-label="Execution mode">
          <button
            type="button"
            className={`${styles.modeBtn}${!isWasm ? ` ${styles.modeBtnLiveActive}` : ""}`}
            onClick={() => onModeChange("live")}
            aria-pressed={!isWasm}
          >
            <span className={styles.liveDot} aria-hidden="true" />
            <span>Live Cluster</span>
          </button>
          <button
            type="button"
            className={`${styles.modeBtn}${isWasm ? ` ${styles.modeBtnWasmActive}` : ""}`}
            onClick={() => onModeChange("wasm")}
            aria-pressed={isWasm}
          >
            <span aria-hidden="true">⚡</span>
            <span>Private WASM Sandbox</span>
          </button>
        </div>
      </div>

      {/* WASM Scenario + Speed + Seed */}
      {isWasm && (
        <>
          <span className={styles.divider} aria-hidden="true" />
          <div className={styles.group}>
            <div className={styles.pillStrip} role="group" aria-label="Tactical scenario">
              {SCENARIO_ORDER.map((sc) => (
                <button
                  key={sc}
                  type="button"
                  className={`${styles.segBtn}${hud.scenario === sc ? ` ${styles.segBtnActive}` : ""}`}
                  onClick={() => onScenarioChange(sc)}
                  aria-pressed={hud.scenario === sc}
                >
                  {SCENARIO_LABELS[sc]}
                </button>
              ))}
            </div>

            <div className={styles.pillStrip} role="group" aria-label="Simulation speed">
              {SPEED_OPTIONS.map((sp) => (
                <button
                  key={sp}
                  type="button"
                  className={`${styles.segBtn}${hud.speed === sp ? ` ${styles.segBtnActive}` : ""}`}
                  onClick={() => onSpeedChange(sp)}
                  aria-pressed={hud.speed === sp}
                >
                  {sp}×
                </button>
              ))}
              <button
                type="button"
                className={`${styles.segBtn}${hud.paused ? ` ${styles.segBtnActive}` : ""}`}
                onClick={onTogglePause}
                aria-pressed={hud.paused}
                title={hud.paused ? "Resume simulation" : "Pause simulation"}
              >
                {hud.paused ? "▶ Play" : "⏸ Pause"}
              </button>
            </div>

            <form onSubmit={handleSeedSubmit} className={styles.seedLabel}>
              <span>SEED</span>
              <input
                type="number"
                min={0}
                step={1}
                value={seedDraft}
                onChange={(e) => setSeedDraft(e.target.value)}
                onBlur={() => {
                  const parsed = Number.parseInt(seedDraft, 10);
                  if (Number.isFinite(parsed) && parsed >= 0 && parsed !== hud.seed) {
                    onScenarioChange(hud.scenario, parsed);
                  } else {
                    setSeedDraft(String(hud.seed));
                  }
                }}
                className={styles.seedInput}
                aria-label="Deterministic simulation seed"
              />
            </form>
          </div>
        </>
      )}

      {/* One-Click Interference & Spawn */}
      <span className={styles.divider} aria-hidden="true" />
      <div className={styles.group}>
        <button
          type="button"
          className={`${styles.actionBtn} ${styles.actionDanger}`}
          onClick={onKillRelay}
          disabled={busyAction !== null}
        >
          <span aria-hidden="true">💥</span>
          <span>Kill Relay</span>
        </button>
        <button
          type="button"
          className={`${styles.actionBtn} ${styles.actionWarn}`}
          onClick={onEmpCut}
          disabled={busyAction !== null}
        >
          <span aria-hidden="true">⚡</span>
          <span>EMP Cut</span>
        </button>
        <button
          type="button"
          className={`${styles.actionBtn} ${styles.actionWarn}`}
          onClick={onJamComms}
          disabled={busyAction !== null}
        >
          <span aria-hidden="true">📡</span>
          <span>Jam/Dup Comms</span>
        </button>
        <button
          type="button"
          className={`${styles.actionBtn} ${styles.actionPrimary}`}
          onClick={onSpawnMission}
          disabled={busyAction !== null}
        >
          <span>+ Request Support</span>
        </button>
      </div>

      {/* Inspector, Camera, Quality, Telemetry */}
      <div className={styles.group}>
        <button
          type="button"
          className={`${styles.actionBtn} ${styles.actionInspect}`}
          onClick={onOpenInspector}
        >
          <span>Inspect Stack</span>
        </button>
        <button
          type="button"
          className={styles.segBtn}
          onClick={onResetCamera}
          title="Reset camera (R)"
          aria-label="Reset camera position"
        >
          R
        </button>
        <button
          type="button"
          className={styles.segBtn}
          onClick={onToggleQuality}
          title="Toggle selective bloom quality"
        >
          {quality === "ultra" ? "Ultra" : "Balanced"}
        </button>
        <span className={styles.telemetryReadout} title="WebGL2 renderer telemetry">
          <span className={styles.telemetryFps}>{fps > 0 ? `${fps} FPS` : "-- FPS"}</span>
          <span>{drawCalls} dc</span>
          {isWasm && lastStepMs !== null && (
            <span className={styles.telemetryLat}>{lastStepMs.toFixed(1)} ms</span>
          )}
        </span>
      </div>
    </div>
  );
}
