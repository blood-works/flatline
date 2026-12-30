"use client";

import { useMemo, useState } from "react";
import {
  INITIAL_BANK_TOTAL,
  INITIAL_TOTAL_STOCK,
  getVisualEventKind,
  type HudSnapshot,
  type VisualEvent,
} from "../../engine/contracts.ts";
import { formatCompact } from "./useSimHud.ts";
import styles from "./LiveStreamFeed.module.css";

const MAX_DISPLAY_EVENTS = 24;

type PillTone = "cyan" | "sky" | "indigo" | "emerald" | "amber" | "red" | "violet" | "slate";

interface FormattedEventRow {
  key: string;
  seq: number;
  tag: string;
  tone: PillTone;
  workflowId: string;
  detail: string;
}

export interface LiveStreamFeedProps {
  hud: HudSnapshot;
  onInspectWorkflow: (workflowId: string) => void;
}

function truncateId(raw: string, maxLen = 16): string {
  if (!raw || raw.length <= maxLen) return raw;
  const head = Math.max(6, Math.floor((maxLen - 1) * 0.6));
  const tail = Math.max(3, maxLen - head - 1);
  return `${raw.slice(0, head)}…${raw.slice(-tail)}`;
}

function formatVisualEvent(event: VisualEvent, fallbackIdx: number): FormattedEventRow | null {
  const kind = getVisualEventKind(event);
  if (!kind) return null;

  switch (kind) {
    case "MissionSpawned": {
      const d = (event as Extract<VisualEvent, { MissionSpawned: unknown }>).MissionSpawned;
      return {
        key: `${d.seq}-${kind}-${fallbackIdx}`,
        seq: d.seq,
        tag: "INGEST",
        tone: "cyan",
        workflowId: d.workflow_id,
        detail: `${d.label || d.family} → hub`,
      };
    }
    case "VaultCommitted": {
      const d = (event as Extract<VisualEvent, { VaultCommitted: unknown }>).VaultCommitted;
      return {
        key: `${d.seq}-${kind}-${fallbackIdx}`,
        seq: d.seq,
        tag: "WAL ✓",
        tone: "sky",
        workflowId: d.workflow_id,
        detail: `committed rev ${d.revision}${d.status_tag ? ` · ${d.status_tag}` : ""}`,
      };
    }
    case "PodClaimed": {
      const d = (event as Extract<VisualEvent, { PodClaimed: unknown }>).PodClaimed;
      return {
        key: `${d.seq}-${kind}-${fallbackIdx}`,
        seq: d.seq,
        tag: "RELAY",
        tone: "indigo",
        workflowId: d.workflow_id,
        detail: `Relay ${d.pod_idx + 1} claimed ${d.activity} (att ${d.attempt})`,
      };
    }
    case "PodHeartbeat": {
      const d = (event as Extract<VisualEvent, { PodHeartbeat: unknown }>).PodHeartbeat;
      return {
        key: `${d.seq}-${kind}-${fallbackIdx}`,
        seq: d.seq,
        tag: "BEAT",
        tone: "slate",
        workflowId: d.workflow_id,
        detail: `Relay ${d.pod_idx + 1} lease ${Math.round(d.lease_remaining_pct)}%`,
      };
    }
    case "ExternalEffectApplied": {
      const d = (event as Extract<VisualEvent, { ExternalEffectApplied: unknown }>)
        .ExternalEffectApplied;
      return {
        key: `${d.seq}-${kind}-${fallbackIdx}`,
        seq: d.seq,
        tag: d.succeeded ? "ROUTED" : "FAIL",
        tone: d.succeeded ? "emerald" : "red",
        workflowId: d.workflow_id,
        detail: `${d.succeeded ? "delivered" : "failed"} ${d.activity} → ${d.target_label}`,
      };
    }
    case "PodCrashed": {
      const d = (event as Extract<VisualEvent, { PodCrashed: unknown }>).PodCrashed;
      return {
        key: `${d.seq}-${kind}-${fallbackIdx}`,
        seq: d.seq,
        tag: "OUTAGE",
        tone: "red",
        workflowId: d.workflow_id,
        detail: `Relay ${d.pod_idx + 1} offline; WAL holding ${d.activity || "in-flight"}`,
      };
    }
    case "UnknownShieldRaised": {
      const d = (event as Extract<VisualEvent, { UnknownShieldRaised: unknown }>)
        .UnknownShieldRaised;
      return {
        key: `${d.seq}-${kind}-${fallbackIdx}`,
        seq: d.seq,
        tag: "HELD",
        tone: "amber",
        workflowId: d.workflow_id,
        detail: `UnknownOutcome ${d.activity} · dup blocked`,
      };
    }
    case "ReconcilerProbed": {
      const d = (event as Extract<VisualEvent, { ReconcilerProbed: unknown }>).ReconcilerProbed;
      return {
        key: `${d.seq}-${kind}-${fallbackIdx}`,
        seq: d.seq,
        tag: "VERIFY",
        tone: "emerald",
        workflowId: d.workflow_id,
        detail: `confirmed ${d.resolution} → resumed`,
      };
    }
    case "VaultPowerCut": {
      const d = (event as Extract<VisualEvent, { VaultPowerCut: unknown }>).VaultPowerCut;
      return {
        key: `${d.seq}-${kind}-${fallbackIdx}`,
        seq: d.seq,
        tag: "POWER",
        tone: "amber",
        workflowId: "",
        detail: `cut #${d.crash_number}; ${d.leases_dropped} lease(s) recovered`,
      };
    }
    case "WebhookDelivered": {
      const d = (event as Extract<VisualEvent, { WebhookDelivered: unknown }>).WebhookDelivered;
      return {
        key: `${d.seq}-${kind}-${fallbackIdx}`,
        seq: d.seq,
        tag: d.duplicate ? "DUP DROP" : "WEBHOOK",
        tone: d.duplicate ? "violet" : "cyan",
        workflowId: d.workflow_id,
        detail: d.duplicate
          ? `duplicate dropped · ${d.signal_name}`
          : `signal · ${d.signal_name}`,
      };
    }
    case "ReturnAckDelivered": {
      const d = (event as Extract<VisualEvent, { ReturnAckDelivered: unknown }>)
        .ReturnAckDelivered;
      return {
        key: `${d.seq}-${kind}-${fallbackIdx}`,
        seq: d.seq,
        tag: d.succeeded ? "ACK ✓" : "NACK",
        tone: d.succeeded ? "emerald" : "red",
        workflowId: d.workflow_id,
        detail: `two-way ACK · ${d.activity}`,
      };
    }
    case "DlqParked": {
      const d = (event as Extract<VisualEvent, { DlqParked: unknown }>).DlqParked;
      return {
        key: `${d.seq}-${kind}-${fallbackIdx}`,
        seq: d.seq,
        tag: "DLQ",
        tone: "amber",
        workflowId: d.workflow_id,
        detail: `parked ${d.activity}`,
      };
    }
    case "DlqReplayed": {
      const d = (event as Extract<VisualEvent, { DlqReplayed: unknown }>).DlqReplayed;
      return {
        key: `${d.seq}-${kind}-${fallbackIdx}`,
        seq: d.seq,
        tag: "REPLAY",
        tone: "emerald",
        workflowId: d.workflow_id,
        detail: `replayed ${truncateId(d.idempotency_key, 18)}`,
      };
    }
    case "QueueToggled": {
      const d = (event as Extract<VisualEvent, { QueueToggled: unknown }>).QueueToggled;
      return {
        key: `${d.seq}-${kind}-${fallbackIdx}`,
        seq: d.seq,
        tag: d.paused ? "PAUSED" : "RESUMED",
        tone: d.paused ? "amber" : "emerald",
        workflowId: "",
        detail: `queue ${d.queue} ${d.paused ? "paused" : "resumed"}`,
      };
    }
    case "MissionFinished": {
      const d = (event as Extract<VisualEvent, { MissionFinished: unknown }>).MissionFinished;
      return {
        key: `${d.seq}-${kind}-${fallbackIdx}`,
        seq: d.seq,
        tag: "DONE ✓",
        tone: "emerald",
        workflowId: d.workflow_id,
        detail: `${d.family} → ${d.status_tag} (0 loss)`,
      };
    }
  }
}

export function LiveStreamFeed({ hud, onInspectWorkflow }: LiveStreamFeedProps) {
  const [minimized, setMinimized] = useState(false);

  const isLive = hud.mode === "live";
  const snap = hud.frame?.snapshot ?? null;
  const stats = hud.liveStats;

  const lostCount = isLive
    ? (stats?.invariant_violations ?? snap?.violations.length ?? 0)
    : (snap?.violations.length ?? 0);
  const dupCount = isLive
    ? (stats?.double_executions ?? snap?.double_executions ?? 0)
    : (snap?.double_executions ?? 0);
  const hasFault = lostCount > 0 || dupCount > 0;

  const rows = useMemo(() => {
    const slice = hud.recentVisualEvents.slice(-MAX_DISPLAY_EVENTS);
    const out: FormattedEventRow[] = [];
    for (let i = slice.length - 1; i >= 0; i -= 1) {
      const row = formatVisualEvent(slice[i], i);
      if (row) out.push(row);
    }
    return out;
  }, [hud.recentVisualEvents]);

  if (minimized) {
    return (
      <button
        type="button"
        className={styles.minimizedBtn}
        onClick={() => setMinimized(false)}
        aria-label="Expand Stream Log and zero-loss accounting panel"
      >
        <span
          className={`${styles.liveDot}${
            !hud.connected
              ? ` ${styles.liveDotOffline}`
              : !isLive
                ? ` ${styles.liveDotWasm}`
                : ""
          }`}
          aria-hidden="true"
        />
        <span>Stream Log</span>
        <span className={hasFault ? styles.minimizedFail : styles.minimizedZero}>
          LOST:{lostCount} · DUP:{dupCount}
        </span>
      </button>
    );
  }

  const activeFlows = snap
    ? snap.payments.active + snap.orders.active + snap.docs.active + snap.batches.active
    : 0;
  const heldIntents = snap ? snap.unknown_outcomes_pending + snap.dlq_pending : 0;
  const terminalDelivered = snap
    ? snap.payments.completed +
      snap.payments.compensated +
      snap.payments.escalated +
      snap.payments.rejected +
      snap.orders.completed +
      snap.orders.compensated +
      snap.orders.escalated +
      snap.orders.rejected +
      snap.docs.completed +
      snap.docs.compensated +
      snap.docs.escalated +
      snap.docs.rejected +
      snap.batches.completed +
      snap.batches.compensated +
      snap.batches.escalated +
      snap.batches.rejected
    : 0;

  const stockTotal = snap
    ? snap.stock_available + snap.stock_reserved + snap.stock_shipped
    : null;
  const walIntact =
    snap !== null &&
    snap.bank_total === INITIAL_BANK_TOTAL &&
    stockTotal === INITIAL_TOTAL_STOCK &&
    !hasFault;
  const basesLabel = snap ? `${Math.round(snap.bank_total / 1000)}K` : "—";
  const depotsLabel = stockTotal !== null ? String(stockTotal) : "—";

  return (
    <aside
      className={`${styles.panel}${hasFault ? ` ${styles.panelAlert}` : ""}`}
      aria-label="Live message stream and zero-loss proof log"
    >
      <div className={styles.header}>
        <div className={styles.headerLeft}>
          <span
            className={`${styles.liveDot}${
              !hud.connected
                ? ` ${styles.liveDotOffline}`
                : !isLive
                  ? ` ${styles.liveDotWasm}`
                  : ""
            }`}
            aria-hidden="true"
          />
          <h3 className={styles.title}>Stream Log</h3>
          <span className={styles.headerMeta}>
            {isLive ? "Live Events" : "WASM Events"} · {rows.length}
          </span>
        </div>
        <button
          type="button"
          className={styles.toggleBtn}
          onClick={() => setMinimized(true)}
          aria-label="Minimize Stream Log"
          title="Minimize Stream Log"
        >
          Hide
        </button>
      </div>

      <div className={styles.accountingStrip} aria-live="polite">
        {isLive ? (
          <>
            <span className={styles.metric}>
              <span className={styles.metricLabel}>ING</span>
              <span className={styles.metricValue}>
                {stats ? formatCompact(stats.events_ingested) : "—"}
              </span>
            </span>
            <span className={styles.metric}>
              <span className={styles.metricLabel}>COMP</span>
              <span className={styles.metricValue}>
                {stats ? formatCompact(stats.workflows_completed) : "—"}
              </span>
            </span>
            <span className={styles.metric}>
              <span className={styles.metricLabel}>DELIV</span>
              <span className={styles.metricValue}>
                {stats ? formatCompact(stats.consumer_deliveries) : "—"}
              </span>
            </span>
            <span className={styles.metric}>
              <span className={styles.metricLabel}>SURV</span>
              <span className={styles.metricValue}>
                {stats ? formatCompact(stats.crashes_survived) : "—"}
              </span>
            </span>
            <span className={styles.metric}>
              <span className={styles.metricLabel}>RECON</span>
              <span className={styles.metricValue}>
                {stats ? formatCompact(stats.unknown_reconciled) : "—"}
              </span>
            </span>
            <span className={styles.metric}>
              <span className={styles.metricLabel}>LOST:</span>
              <span className={lostCount > 0 ? styles.metricBad : styles.metricOk}>
                {lostCount}
              </span>
            </span>
            <span className={styles.metric}>
              <span className={styles.metricLabel}>DUP:</span>
              <span className={dupCount > 0 ? styles.metricBad : styles.metricOk}>{dupCount}</span>
            </span>
          </>
        ) : (
          <>
            <span className={styles.metric}>
              <span className={styles.metricLabel}>SENT</span>
              <span className={styles.metricValue}>
                {snap ? formatCompact(snap.total_workflows) : "—"}
              </span>
            </span>
            <span
              className={styles.metric}
              title="Active workflows / Pending UnknownOutcome + DLQ intents"
            >
              <span className={styles.metricLabel}>ACT/HLD</span>
              <span className={heldIntents > 0 ? styles.metricWarn : styles.metricValue}>
                {snap ? `${activeFlows}/${heldIntents}` : "—"}
              </span>
            </span>
            <span className={styles.metric}>
              <span className={styles.metricLabel}>DELIV</span>
              <span className={styles.metricValue}>
                {snap ? formatCompact(terminalDelivered) : "—"}
              </span>
            </span>
            <span className={styles.metric}>
              <span className={styles.metricLabel}>LOST:</span>
              <span className={lostCount > 0 ? styles.metricBad : styles.metricOk}>
                {lostCount}
              </span>
            </span>
            <span className={styles.metric}>
              <span className={styles.metricLabel}>DUP:</span>
              <span className={dupCount > 0 ? styles.metricBad : styles.metricOk}>{dupCount}</span>
            </span>
            <span
              className={`${styles.walTag}${walIntact ? "" : ` ${styles.walTagWarn}`}`}
              title="Continuous conservation oracle over bank accounts and depot stock"
            >
              {snap ? `${walIntact ? "WAL INTACT" : "CHECK"} · BASES ${basesLabel} · DEPOTS ${depotsLabel}` : "WAL INIT"}
            </span>
          </>
        )}
      </div>

      <div className={styles.list} role="log" aria-live="polite" aria-label="Streaming workflow events">
        {rows.length === 0 ? (
          <div className={styles.empty}>
            {hud.connected
              ? "Waiting for workflow events…"
              : isLive
                ? "Connecting to live cluster stream…"
                : "Starting WASM sandbox…"}
          </div>
        ) : (
          rows.map((row) => {
            const hasWf = row.workflowId.length > 0;
            const content = (
              <>
                <span className={styles.seq}>#{row.seq}</span>
                <span className={`${styles.pill} ${styles[`pill_${row.tone}`]}`}>{row.tag}</span>
                <span
                  className={hasWf ? styles.wfId : styles.wfIdEmpty}
                  title={hasWf ? `Inspect ${row.workflowId}` : undefined}
                >
                  {hasWf ? truncateId(row.workflowId) : "—"}
                </span>
                <span className={styles.detail} title={row.detail}>
                  {row.detail}
                </span>
              </>
            );
            if (hasWf) {
              return (
                <button
                  key={row.key}
                  type="button"
                  className={styles.rowBtn}
                  onClick={() => onInspectWorkflow(row.workflowId)}
                  aria-label={`Inspect workflow ${row.workflowId}: ${row.tag} ${row.detail}`}
                >
                  {content}
                </button>
              );
            }
            return (
              <div key={row.key} className={styles.row}>
                {content}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
