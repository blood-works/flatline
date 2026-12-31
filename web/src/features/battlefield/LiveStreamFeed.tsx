"use client";

import { useEffect, useRef, useState } from "react";
import {
  INITIAL_BANK_TOTAL,
  INITIAL_TOTAL_STOCK,
  getVisualEventKind,
  type HudSnapshot,
  type VisualEvent,
} from "../../engine/contracts.ts";
import { RELAY_PODS } from "../../scene/coordinates.ts";
import { AnimatedNumber, FittedCount } from "../reliability/AnimatedNumber";
import styles from "./LiveStreamFeed.module.css";

const MAX_DISPLAY_EVENTS = 24;
const MAX_PENDING_EVENTS = 96;
const TRICKLE_INTERVAL_MS = 95;
const DRAIN_FLASH_MS = 1_200;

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
  counters: HudSnapshot;
  relayHeldCounts?: readonly [number, number, number, number];
  pausedQueues?: readonly string[];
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
        detail: `${d.label === "web-c2" ? "web-console" : d.label || d.family} → hub`,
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
        detail: `${d.succeeded ? "delivered" : "failed"} ${d.activity} → ${d.target_label.replace(/^HQ-BASE/, "ACCOUNT")}`,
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

export function LiveStreamFeed({
  hud,
  counters,
  relayHeldCounts = [0, 0, 0, 0],
  pausedQueues = [],
  onInspectWorkflow,
}: LiveStreamFeedProps) {
  const [minimized, setMinimized] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [visibleRows, setVisibleRows] = useState<FormattedEventRow[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [drainActive, setDrainActive] = useState<[boolean, boolean, boolean, boolean]>([
    false,
    false,
    false,
    false,
  ]);

  const pendingRef = useRef<VisualEvent[]>([]);
  const seenSeqRef = useRef<number>(0);
  const seenObjRef = useRef<WeakSet<VisualEvent>>(new WeakSet());
  const rowCounterRef = useRef<number>(0);
  const lastModeRef = useRef(hud.mode);
  const isHoveredRef = useRef(false);
  isHoveredRef.current = isHovered;

  const prevPausedRef = useRef<[boolean, boolean, boolean, boolean]>([false, false, false, false]);
  const prevHeldRef = useRef<[number, number, number, number]>([0, 0, 0, 0]);
  const drainUntilRef = useRef<[number, number, number, number]>([0, 0, 0, 0]);

  const isLive = hud.mode === "live";
  const snap = hud.frame?.snapshot ?? null;
  const stats = hud.liveStats;

  // Reset stream queue cleanly on mode switch or cursor reset.
  useEffect(() => {
    if (lastModeRef.current !== hud.mode) {
      lastModeRef.current = hud.mode;
      pendingRef.current = [];
      seenSeqRef.current = 0;
      seenObjRef.current = new WeakSet();
      setVisibleRows([]);
      setPendingCount(0);
      drainUntilRef.current = [0, 0, 0, 0];
      setDrainActive([false, false, false, false]);
    }
  }, [hud.mode]);

  // Enqueue newly arrived VisualEvents for smooth ~95 ms trickle display.
  useEffect(() => {
    const incoming = hud.recentVisualEvents;
    if (incoming.length === 0) {
      if (pendingRef.current.length > 0 || visibleRows.length > 0) {
        pendingRef.current = [];
        seenSeqRef.current = 0;
        seenObjRef.current = new WeakSet();
        setVisibleRows([]);
        setPendingCount(0);
      }
      return;
    }

    const firstKind = getVisualEventKind(incoming[0]);
    const firstSeq = firstKind
      ? ((incoming[0] as Record<string, { seq?: number }>)[firstKind]?.seq ?? 0)
      : 0;
    const lastKind = getVisualEventKind(incoming[incoming.length - 1]);
    const lastSeq = lastKind
      ? ((incoming[incoming.length - 1] as Record<string, { seq?: number }>)[lastKind]?.seq ?? 0)
      : 0;

    if (lastSeq > 0 && lastSeq < seenSeqRef.current) {
      // Scenario reset / cursor reset rolled sequence backwards.
      pendingRef.current = [];
      seenSeqRef.current = 0;
      seenObjRef.current = new WeakSet();
      setVisibleRows([]);
    } else if (firstSeq > seenSeqRef.current && seenSeqRef.current > 0 && incoming.length > MAX_DISPLAY_EVENTS) {
      // Large jump after reconnect: start from newest window.
      seenSeqRef.current = 0;
    }

    for (const ev of incoming) {
      const k = getVisualEventKind(ev);
      if (!k) continue;
      const s = (ev as Record<string, { seq?: number }>)[k]?.seq ?? 0;
      if (s > 0) {
        if (s <= seenSeqRef.current) continue;
        seenSeqRef.current = s;
      } else {
        if (seenObjRef.current.has(ev)) continue;
        seenObjRef.current.add(ev);
      }
      pendingRef.current.push(ev);
    }

    if (pendingRef.current.length > MAX_PENDING_EVENTS) {
      pendingRef.current.splice(0, pendingRef.current.length - MAX_PENDING_EVENTS);
    }
    setPendingCount(pendingRef.current.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hud.recentVisualEvents]);

  // Smooth ~95 ms trickle timer (pauses auto-prepend while cursor hovers log list).
  useEffect(() => {
    const id = globalThis.setInterval(() => {
      if (isHoveredRef.current) return;
      if (pendingRef.current.length === 0) return;
      const nextEv = pendingRef.current.shift();
      if (!nextEv) return;
      rowCounterRef.current += 1;
      const row = formatVisualEvent(nextEv, rowCounterRef.current);
      if (row) {
        setVisibleRows((prev) => [row, ...prev].slice(0, MAX_DISPLAY_EVENTS));
      }
      setPendingCount(pendingRef.current.length);
    }, TRICKLE_INTERVAL_MS);
    return () => globalThis.clearInterval(id);
  }, []);

  // Track per-relay transition from paused/held -> draining emerald countdown.
  useEffect(() => {
    const now = Date.now();
    let changed = false;
    const nextDrain: [boolean, boolean, boolean, boolean] = [false, false, false, false];
    for (let i = 0; i < 4; i++) {
      const isPaused = pausedQueues.includes(RELAY_PODS[i].queue);
      const held = relayHeldCounts[i];
      const wasPaused = prevPausedRef.current[i];
      const wasHeld = prevHeldRef.current[i];
      if ((wasPaused && !isPaused) || (!isPaused && held < wasHeld && wasHeld > 0)) {
        drainUntilRef.current[i] = now + DRAIN_FLASH_MS;
      }
      prevPausedRef.current[i] = isPaused;
      prevHeldRef.current[i] = held;
      const active = !isPaused && (held > 0 || now < drainUntilRef.current[i]);
      nextDrain[i] = active;
      if (active !== drainActive[i]) changed = true;
    }
    if (changed) {
      setDrainActive(nextDrain);
    }
    const pendingClear = nextDrain.some((v, idx) => v && relayHeldCounts[idx] === 0);
    if (pendingClear) {
      const t = globalThis.setTimeout(() => {
        const cur = Date.now();
        setDrainActive([
          relayHeldCounts[0] > 0 || cur < drainUntilRef.current[0],
          relayHeldCounts[1] > 0 || cur < drainUntilRef.current[1],
          relayHeldCounts[2] > 0 || cur < drainUntilRef.current[2],
          relayHeldCounts[3] > 0 || cur < drainUntilRef.current[3],
        ]);
      }, DRAIN_FLASH_MS + 40);
      return () => globalThis.clearTimeout(t);
    }
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pausedQueues, relayHeldCounts]);

  const lostCount = isLive
    ? (stats?.invariant_violations ?? snap?.violations.length ?? 0)
    : (snap?.violations.length ?? 0);
  const dupCount = isLive
    ? (stats?.double_executions ?? snap?.double_executions ?? 0)
    : (snap?.double_executions ?? 0);
  const hasFault = lostCount > 0 || dupCount > 0;
  const rows = visibleRows;

  if (minimized) {
    return (
      <button
        type="button"
        className={styles.minimizedBtn}
        onClick={() => setMinimized(false)}
        aria-label="Expand stream log and message totals"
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
        <span>Stream log</span>
        <span className={hasFault ? styles.minimizedFail : styles.minimizedZero}>
          LOST:{lostCount} · DUP:{dupCount}
        </span>
      </button>
    );
  }

  const latest = counters.liveStats;
  const sampled = counters.frame?.snapshot;
  const wasmTopLevelSent = sampled
    ? sampled.payments.submitted + sampled.orders.submitted + sampled.docs.submitted + sampled.batches.submitted
    : 0;
  const activeFlows = sampled
    ? sampled.payments.active + sampled.orders.active + sampled.docs.active + sampled.batches.active
    : 0;
  const heldIntents = snap ? snap.unknown_outcomes_pending + snap.dlq_pending : 0;
  const terminalDelivered = sampled
    ? sampled.payments.completed +
      sampled.payments.compensated +
      sampled.payments.escalated +
      sampled.payments.rejected +
      sampled.orders.completed +
      sampled.orders.compensated +
      sampled.orders.escalated +
      sampled.orders.rejected +
      sampled.docs.completed +
      sampled.docs.compensated +
      sampled.docs.escalated +
      sampled.docs.rejected +
      sampled.batches.completed +
      sampled.batches.compensated +
      sampled.batches.escalated +
      sampled.batches.rejected
    : 0;

  const stockTotal = snap
    ? snap.stock_available + snap.stock_reserved + snap.stock_shipped
    : null;
  const walIntact =
    snap !== null &&
    snap.bank_total === INITIAL_BANK_TOTAL &&
    stockTotal === INITIAL_TOTAL_STOCK &&
    !hasFault;
  const basesLabel = snap ? snap.bank_total.toLocaleString("en-GB") : "—";
  const depotsLabel = stockTotal !== null ? String(stockTotal) : "—";

  return (
    <aside
      className={`${styles.panel}${hasFault ? ` ${styles.panelAlert}` : ""}`}
      aria-label="Message stream and totals"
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
          <h3 className={styles.title}>Stream log</h3>
          {isHovered && pendingCount > 0 ? (
            <span className={styles.hoverPausedBadge} title="Move the pointer away to resume updates">
              Paused · {pendingCount} new
            </span>
          ) : (
            <span className={styles.headerMeta}>
              {rows.length} {isLive ? "live" : "WASM"} {rows.length === 1 ? "event" : "events"}
            </span>
          )}
        </div>
        <button
          type="button"
          className={styles.toggleBtn}
          onClick={() => setMinimized(true)}
          aria-label="Hide stream log"
        >
          Hide
        </button>
      </div>

      <div className={styles.accountingStrip} aria-live="polite">
        {isLive ? (
          <>
            <span className={styles.metric}>
              <span className={styles.metricLabel}>ING</span>
              <span className={styles.metricCount}>
                <FittedCount value={latest?.events_ingested} label="Events ingested" />
              </span>
            </span>
            <span className={styles.metric}>
              <span className={styles.metricLabel}>COMP</span>
              <span className={styles.metricCount}>
                <FittedCount value={latest?.workflows_completed} label="Workflows completed" />
              </span>
            </span>
            <span className={styles.metric}>
              <span className={styles.metricLabel}>DELIV</span>
              <span className={styles.metricCount}>
                <FittedCount value={latest?.consumer_deliveries} label="Consumer deliveries" />
              </span>
            </span>
            <span className={styles.metric}>
              <span className={styles.metricLabel}>SURV</span>
              <span className={styles.metricCount}>
                <FittedCount value={latest?.crashes_survived} label="Crashes survived" />
              </span>
            </span>
            <span className={styles.metric}>
              <span className={styles.metricLabel}>RESOLVED</span>
              <span className={styles.metricCount}>
                <FittedCount value={latest?.unknown_reconciled} label="Unknown reconciled" />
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
              <span className={styles.metricCount}>
                <FittedCount value={sampled ? wasmTopLevelSent : undefined} label="Submitted workflows" instant={hud.paused} />
              </span>
            </span>
            <span
              className={styles.metric}
              title="Active workflows / Pending UnknownOutcome + DLQ intents"
            >
              <span className={styles.metricLabel}>ACT/HLD</span>
              <span className={heldIntents > 0 ? styles.metricWarn : styles.metricValue}>
                <AnimatedNumber value={sampled ? activeFlows : undefined} instant={hud.paused} />/<AnimatedNumber value={snap ? heldIntents : undefined} instant />
              </span>
            </span>
            <span className={styles.metric}>
              <span className={styles.metricLabel}>DELIV</span>
              <span className={styles.metricCount}>
                <FittedCount value={sampled ? terminalDelivered : undefined} label="Finished workflows" instant={hud.paused} />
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
              title="Continuous conservation oracle over bank accounts and inventory"
            >
              {snap ? `${walIntact ? "WAL INTACT" : "CHECK"} · FUNDS ${basesLabel} · STOCK ${depotsLabel}` : "WAL INIT"}
            </span>
          </>
        )}
      </div>

      <div className={styles.backlogStrip} aria-label="Per-relay queue backlog and drain meters">
        {RELAY_PODS.map((pod, idx) => {
          const isPaused = pausedQueues.includes(pod.queue);
          const held = relayHeldCounts[idx];
          const isDraining = !isPaused && (held > 0 || drainActive[idx]);
          const pct = isPaused && held === 0 ? 100 : Math.min(100, Math.round((held / 6) * 100));
          const label = isPaused
            ? held > 0
              ? `${held} HELD`
              : "Paused"
            : isDraining
              ? held > 0
                ? `DRAIN ${held}`
                : "Draining"
              : "0";
          return (
            <div
              key={pod.id}
              className={`${styles.backlogCell}${
                isPaused
                  ? ` ${styles.backlogPaused}`
                  : isDraining
                    ? ` ${styles.backlogDraining}`
                    : ""
              }`}
              title={`${pod.name} (${pod.queue}): ${label}`}
            >
              <span className={styles.backlogName}>R{idx + 1}</span>
              <span className={styles.backlogTrack} aria-hidden="true">
                <span
                  className={`${styles.backlogFill}${
                    isPaused
                      ? ` ${styles.backlogFillAmber}`
                      : isDraining
                        ? ` ${styles.backlogFillEmerald}`
                        : ` ${styles.backlogFillIdle}`
                  }`}
                  style={{ width: `${isPaused || isDraining ? Math.max(14, pct) : 0}%` }}
                />
              </span>
              <span className={styles.backlogCount}>{label}</span>
            </div>
          );
        })}
      </div>

      <div
        className={styles.list}
        role="log"
        aria-live="polite"
        aria-label="Streaming workflow events"
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
      >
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
                <span className={`${styles.eventName} ${styles[`event_${row.tone}`]}`}>{row.tag}</span>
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
