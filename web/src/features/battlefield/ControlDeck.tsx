"use client";

import { AnimatedNumber, AnimatedReading } from "../reliability/AnimatedNumber";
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
  GreenGrid: "Normal load",
  CommsBlackout: "Lost replies",
  EwStorm: "Mixed faults",
  EmpPowerCut: "Power failure",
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
  intermittentPower: boolean;
  onModeChange: (mode: SimMode) => void;
  onScenarioChange: (scenario: ScenarioId, seed?: number) => void;
  onSpeedChange: (speed: SimSpeed) => void;
  onTogglePause: () => void;
  onStrikeRelay: () => void;
  onAttackEndpoint: () => void;
  onEmpCut: () => void;
  onToggleIntermittentPower: () => void;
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
  intermittentPower,
  onModeChange,
  onScenarioChange,
  onSpeedChange,
  onTogglePause,
  onStrikeRelay,
  onAttackEndpoint,
  onEmpCut,
  onToggleIntermittentPower,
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
    <div className={styles.deck} role="toolbar" aria-label="Simulation and fault controls">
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
            <span>Live cluster</span>
          </button>
          <button
            type="button"
            className={`${styles.modeBtn}${isWasm ? ` ${styles.modeBtnWasmActive}` : ""}`}
            onClick={() => onModeChange("wasm")}
            aria-pressed={isWasm}
          >
            <span>WASM sandbox</span>
          </button>
        </div>
      </div>

      {/* WASM Scenario + Speed + Seed */}
      {isWasm && (
        <>
          <div className={styles.group}>
            <div className={styles.pillStrip} role="group" aria-label="Simulation scenario">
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
                {hud.paused ? "Play" : "Pause"}
              </button>
            </div>

            <form onSubmit={handleSeedSubmit} className={styles.seedLabel}>
              <span>Seed</span>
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

      {/* Fault injection */}
      <div className={styles.actions}>
        <button
          type="button"
          className={styles.actionBtn}
          onClick={onStrikeRelay}
          disabled={busyAction !== null}
          title="Stop one relay. Messages queue until the relay recovers."
        >
          <span>Stop relay</span>
        </button>
        <button
          type="button"
          className={styles.actionBtn}
          onClick={onAttackEndpoint}
          disabled={busyAction !== null}
          title="Pause an endpoint to hold deliveries at its relay."
        >
          <span>Pause endpoint</span>
        </button>
        <button
          type="button"
          className={styles.actionBtn}
          onClick={onEmpCut}
          disabled={busyAction !== null}
          title="Interrupt power to the hub and watch delivery resume after recovery."
        >
          <span>Cut power</span>
        </button>
        <button
          type="button"
          className={styles.actionBtn}
          onClick={onToggleIntermittentPower}
          aria-pressed={intermittentPower}
          title="Toggle periodic brownouts every ~8s to test WAL freeze & recovery"
        >
          <span>Intermittent power</span>
        </button>
        <button
          type="button"
          className={styles.actionBtn}
          onClick={onJamComms}
          disabled={busyAction !== null}
          title="Deliver a duplicate webhook to test deduplication."
        >
          <span>Duplicate webhook</span>
        </button>
        <button
          type="button"
          className={`${styles.actionBtn} ${styles.actionPrimary}`}
          onClick={onSpawnMission}
          disabled={busyAction !== null}
        >
          <span>Send message</span>
        </button>
      </div>

      {/* Inspector, Camera, Quality, Telemetry */}
      <div className={styles.group}>
        <button
          type="button"
          className={styles.actionBtn}
          onClick={onOpenInspector}
        >
          <span>Inspect stack</span>
        </button>
        <button
          type="button"
          className={styles.segBtn}
          onClick={onResetCamera}
          title="Reset camera (R)"
          aria-label="Reset camera position"
        >
          Reset view
        </button>
        <button
          type="button"
          className={styles.segBtn}
          onClick={onToggleQuality}
          title="Toggle rendering quality" aria-label={"Rendering quality, " + quality}
        >
          {quality === "ultra" ? "Ultra" : "Balanced"}
        </button>
        <span className={styles.telemetryReadout} title="WebGL2 renderer telemetry">
          <span className={styles.fps}><AnimatedNumber value={fps > 0 ? fps : undefined} /> FPS</span>
          <span><AnimatedNumber value={drawCalls} /> dc</span>
          {isWasm && lastStepMs !== null && (
            <span><AnimatedReading value={lastStepMs.toFixed(1)} instant={hud.paused} /> ms</span>
          )}
        </span>
      </div>
    </div>
  );
}
