"use client";

import type { HudSnapshot } from "../../engine/contracts.ts";
import { AnimatedNumber, AnimatedReading, FittedCount } from "../reliability/AnimatedNumber";
import { formatUptime } from "./useSimHud.ts";
import styles from "./ClusterRibbon.module.css";

interface TopologyPillDef {
  id: string;
  label: string;
  role: "producer" | "hub" | "worker" | "store";
  podIdx?: number;
}

const TOPOLOGY_PILLS: readonly TopologyPillDef[] = [
  { id: "producer", label: "producer", role: "producer" },
  { id: "hub", label: "flatline-hub", role: "hub" },
  { id: "worker-alpha", label: "worker-alpha", role: "worker", podIdx: 0 },
  { id: "worker-beta", label: "worker-beta", role: "worker", podIdx: 1 },
  { id: "store", label: "store", role: "store" },
];

export interface ClusterRibbonProps {
  hud: HudSnapshot;
  counters: HudSnapshot;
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

export function ClusterRibbon({ hud, counters, onHighlightService }: ClusterRibbonProps) {
  const snap = counters.frame?.snapshot;
  const stats = counters.liveStats;

  const isLive = hud.mode === "live";
  const statusClass = !hud.connected
    ? styles.statusPillOffline
    : isLive
      ? styles.statusPill
      : styles.statusPillWasm;

  const statusLabel = !hud.connected
    ? hud.error
      ? "Hub offline"
      : isLive
        ? "Connecting"
        : "Loading WASM"
    : isLive
      ? `Live · ${stats?.store_backend ?? "sqlite"}`
      : "WASM sandbox";

  const clockLabel = isLive ? "Uptime" : "Tick";
  const eventsCount = isLive ? stats?.events_ingested : snap?.total_workflows;
  const deliveriesCount = isLive ? stats?.consumer_deliveries : counters.frame?.consumer_deliveries;
  const transitionsCount = isLive ? stats?.transitions_processed : snap?.total_transitions;

  const evPerSec = isLive
    ? stats?.events_per_sec
    : snap?.tick_transitions_history.at(-1);

  const doubleExec = isLive
    ? (hud.liveStats?.double_executions ?? hud.frame?.snapshot.double_executions ?? 0)
    : (hud.frame?.snapshot.double_executions ?? 0);

  const violations = isLive
    ? (hud.liveStats?.invariant_violations ?? hud.frame?.snapshot.violations.length ?? 0)
    : (hud.frame?.snapshot.violations.length ?? 0);

  const hasReading = isLive ? !!hud.liveStats : !!hud.frame;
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
                aria-label={`Highlight ${pill.label} in the workflow network`}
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
          <span className={styles.statValue}>
            {isLive ? (
              <AnimatedReading value={stats ? formatUptime(stats.uptime_sec) : undefined} />
            ) : (
              <><AnimatedNumber value={snap?.tick} instant={hud.paused} />/{snap?.total_ticks ?? "—"}</>
            )}
          </span>
        </span>
        <span className={styles.statItem}>
          <span className={styles.statLabel}>{isLive ? "Events" : "Workflows"}</span>
          <span className={styles.statCount}>
            <FittedCount value={eventsCount} label={isLive ? "Events" : "Workflows"} instant={hud.paused} />
          </span>
        </span>
        <span className={`${styles.statItem} ${styles.statItemOptional}`}>
          <span className={styles.statLabel}>Deliveries</span>
          <span className={styles.statCount}>
            <FittedCount value={deliveriesCount} label="Deliveries" instant={hud.paused} />
          </span>
        </span>
        <span className={`${styles.statItem} ${styles.statItemOptional}`}>
          <span className={styles.statLabel}>Transitions</span>
          <span className={styles.statCount}>
            <FittedCount value={transitionsCount} label="Transitions" instant={hud.paused} />
          </span>
        </span>
        <span className={styles.statItem}>
          <span className={styles.statLabel}>{isLive ? "Events/s" : "Steps/tick"}</span>
          <span className={styles.statValue}><AnimatedNumber value={evPerSec} instant={hud.paused} /></span>
        </span>
        <span
          className={`${styles.invariantBadge}${healthyInvariant ? "" : ` ${styles.invariantBadgeFail}`}`}
          title="Duplicate executions and invariant violations"
        >
          {!hasReading ? "Awaiting counts" : healthyInvariant
            ? "0 duplicates"
            : `${doubleExec} duplicates · ${violations} violations`}
        </span>
      </div>
    </div>
  );
}
