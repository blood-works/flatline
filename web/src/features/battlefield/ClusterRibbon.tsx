"use client";

import type { HudSnapshot } from "../../engine/contracts.ts";
import { formatCompact, formatUptime } from "./useSimHud.ts";
import styles from "./ClusterRibbon.module.css";

interface TopologyPillDef {
  id: string;
  label: string;
  role: "producer" | "hub" | "worker" | "store";
  podIdx?: number;
}

const TOPOLOGY_PILLS: readonly TopologyPillDef[] = [
  { id: "producer", label: "frontline-comms", role: "producer" },
  { id: "hub", label: "flatline-hub", role: "hub" },
  { id: "worker-alpha", label: "worker-alpha", role: "worker", podIdx: 0 },
  { id: "worker-beta", label: "worker-beta", role: "worker", podIdx: 1 },
  { id: "store", label: "store", role: "store" },
];

export interface ClusterRibbonProps {
  hud: HudSnapshot;
  onHighlightService: (serviceId: string | null) => void;
}

function getPillDotClass(pill: TopologyPillDef, hud: HudSnapshot): string {
  if (hud.mode === "live" && hud.liveStats) {
    if (pill.role === "store") {
      return hud.liveStats.invariant_violations > 0 ? styles.nodeDotCrash : styles.nodeDot;
    }
    const match = hud.liveStats.nodes.find((n) => {
      if (pill.role === "producer") return n.role === "producer";
      if (pill.role === "hub") return n.role === "hub";
      return n.node_id === pill.id;
    });
    if (!match) return hud.connected ? styles.nodeDotDim : styles.nodeDotWarn;
    const st = match.status.toLowerCase();
    if (st.includes("crash") || st.includes("down") || st.includes("off")) return styles.nodeDotCrash;
    if (st.includes("busy") || st.includes("active")) return styles.nodeDotBusy;
    if (st.includes("warn") || st.includes("pause")) return styles.nodeDotWarn;
    return styles.nodeDot;
  }

  // WASM sandbox mode derives worker dot health from live pod slots
  if (pill.podIdx !== undefined && hud.frame) {
    const slot = hud.frame.pods.find((p) => p.pod_idx === pill.podIdx);
    if (slot) {
      if (slot.crashed_cooldown > 0) return styles.nodeDotCrash;
      if (slot.active) return styles.nodeDotBusy;
    }
  }
  return hud.connected ? styles.nodeDot : styles.nodeDotDim;
}

export function ClusterRibbon({ hud, onHighlightService }: ClusterRibbonProps) {
  const snap = hud.frame?.snapshot;
  const stats = hud.liveStats;

  const isLive = hud.mode === "live";
  const statusClass = !hud.connected
    ? styles.statusPillOffline
    : isLive
      ? styles.statusPill
      : styles.statusPillWasm;

  const statusLabel = !hud.connected
    ? hud.error
      ? "Hub Offline"
      : isLive
        ? "Connecting"
        : "Loading WASM"
    : isLive
      ? `Live · ${stats?.store_backend ?? "sqlite"}`
      : "WASM Sandbox";

  const clockLabel = isLive ? "UPTIME" : "TICK";
  const clockValue = isLive
    ? formatUptime(stats?.uptime_sec ?? 0)
    : `${snap?.tick ?? 0}/${snap?.total_ticks ?? 0}`;

  const eventsCount = isLive
    ? (stats?.events_ingested ?? 0)
    : (snap?.total_workflows ?? 0);

  const deliveriesCount = isLive
    ? (stats?.consumer_deliveries ?? 0)
    : (hud.frame?.consumer_deliveries ?? 0);

  const transitionsCount = isLive
    ? (stats?.transitions_processed ?? 0)
    : (snap?.total_transitions ?? 0);

  const evPerSec = isLive
    ? (stats?.events_per_sec ?? 0)
    : snap && snap.tick_transitions_history.length > 0
      ? snap.tick_transitions_history[snap.tick_transitions_history.length - 1]
      : 0;

  const doubleExec = isLive
    ? (stats?.double_executions ?? snap?.double_executions ?? 0)
    : (snap?.double_executions ?? 0);

  const violations = isLive
    ? (stats?.invariant_violations ?? snap?.violations.length ?? 0)
    : (snap?.violations.length ?? 0);

  const healthyInvariant = doubleExec === 0 && violations === 0;

  return (
    <div className={styles.ribbon} role="region" aria-label="Cluster topology and live telemetry">
      <div className={styles.leftGroup}>
        <span className={`${styles.statusPill} ${statusClass}`}>
          <span className={styles.pulseDot} aria-hidden="true" />
          <span>{statusLabel}</span>
        </span>

        <div
          className={styles.nodeStrip}
          role="group"
          aria-label="Service topology (hover to highlight 3D landmark)"
          onMouseLeave={() => onHighlightService(null)}
        >
          {TOPOLOGY_PILLS.map((pill) => {
            const active = hud.highlightedServiceId === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                className={`${styles.nodePill}${active ? ` ${styles.nodePillActive}` : ""}`}
                onMouseEnter={() => onHighlightService(pill.id)}
                onFocus={() => onHighlightService(pill.id)}
                onBlur={() => onHighlightService(null)}
                aria-label={`Highlight ${pill.label} on 3D battlefield`}
              >
                <span className={`${styles.nodeDot} ${getPillDotClass(pill, hud)}`} aria-hidden="true" />
                <span>{pill.role === "store" && isLive && stats?.store_backend ? stats.store_backend : pill.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className={styles.metricsGroup}>
        <span className={styles.statItem}>
          <span className={styles.statLabel}>{clockLabel}</span>
          <span className={styles.statValue}>{clockValue}</span>
        </span>
        <span className={styles.statItem}>
          <span className={styles.statLabel}>{isLive ? "EVENTS" : "WF"}</span>
          <span className={styles.statValue}>{formatCompact(eventsCount)}</span>
        </span>
        <span className={`${styles.statItem} ${styles.statItemOptional}`}>
          <span className={styles.statLabel}>DELIV</span>
          <span className={styles.statValue}>{formatCompact(deliveriesCount)}</span>
        </span>
        <span className={`${styles.statItem} ${styles.statItemOptional}`}>
          <span className={styles.statLabel}>TX</span>
          <span className={styles.statValue}>{formatCompact(transitionsCount)}</span>
        </span>
        <span className={styles.statItem}>
          <span className={styles.statLabel}>{isLive ? "EV/S" : "TX/TK"}</span>
          <span className={styles.statValue}>{evPerSec}</span>
        </span>
        <span
          className={`${styles.invariantBadge}${healthyInvariant ? "" : ` ${styles.invariantBadgeFail}`}`}
          title="Continuous ExternalWorld idempotency oracle"
        >
          {healthyInvariant
            ? "0 DOUBLE-EXEC"
            : `${doubleExec} DOUBLE · ${violations} VIOL`}
        </span>
      </div>
    </div>
  );
}
