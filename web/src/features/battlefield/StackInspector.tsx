"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { HudSnapshot, SimAction, StatechartEntry } from "../../engine/contracts.ts";
import { Badge } from "../../ui/Badge.tsx";
import { formatCompact, parsePrometheusText } from "./useSimHud.ts";
import styles from "./StackInspector.module.css";

type InspectorTab = "envelope" | "statecharts" | "metrics" | "code";

interface ParsedMermaidChart {
  verdict: string | null;
  states: string[];
  edges: { from: string; to: string; event: string }[];
}

function parseMermaidStatechart(mermaid: string): ParsedMermaidChart {
  let verdict: string | null = null;
  const states: string[] = [];
  const stateSet = new Set<string>();
  const edges: { from: string; to: string; event: string }[] = [];

  for (const rawLine of mermaid.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("%% verdict:")) {
      verdict = line.replace("%% verdict:", "").trim();
      continue;
    }
    const stateDecl = line.match(/^state\s+"([^"]+)"\s+as\s+/);
    if (stateDecl && !stateSet.has(stateDecl[1])) {
      stateSet.add(stateDecl[1]);
      states.push(stateDecl[1]);
      continue;
    }
    const edgeMatch = line.match(/^(\[\*\]|[A-Za-z0-9_]+)\s+-->\s+(\[\*\]|[A-Za-z0-9_]+)(?:\s*:\s*(.+))?$/);
    if (edgeMatch) {
      edges.push({
        from: edgeMatch[1],
        to: edgeMatch[2],
        event: edgeMatch[3]?.trim() ?? "",
      });
    }
  }
  return { verdict, states, edges };
}

function prettyJson(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

export interface StackInspectorProps {
  open: boolean;
  hud: HudSnapshot;
  onClose: () => void;
  onSelectWorkflow: (workflowId: string) => void;
  onAction: (action: SimAction) => void;
}

export function StackInspector({
  open,
  hud,
  onClose,
  onSelectWorkflow,
  onAction,
}: StackInspectorProps) {
  const [tab, setTab] = useState<InspectorTab>("envelope");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [selectedChart, setSelectedChart] = useState<string>("");
  const [showRawMermaid, setShowRawMermaid] = useState(false);
  const [metricsRaw, setMetricsRaw] = useState<string>("");
  const [metricsError, setMetricsError] = useState<string | null>(null);
  const [metricsLoading, setMetricsLoading] = useState(false);
  const [showRawMetrics, setShowRawMetrics] = useState(false);

  const detail = hud.inspectedWorkflow;
  const missions = hud.frame?.missions ?? [];
  const statecharts: readonly StatechartEntry[] = hud.statecharts;

  const activeChartEntry = useMemo(() => {
    if (statecharts.length === 0) return null;
    if (selectedChart) {
      const match = statecharts.find((c) => c.workflow_type === selectedChart || c.name === selectedChart);
      if (match) return match;
    }
    if (detail) {
      const match = statecharts.find((c) => c.workflow_type === detail.workflow_type);
      if (match) return match;
    }
    return statecharts[0];
  }, [detail, selectedChart, statecharts]);

  const parsedChart = useMemo(
    () => (activeChartEntry ? parseMermaidStatechart(activeChartEntry.mermaid) : null),
    [activeChartEntry],
  );

  const parsedProm = useMemo(() => parsePrometheusText(metricsRaw), [metricsRaw]);

  const fetchMetrics = useCallback(async () => {
    if (hud.mode !== "live") return;
    setMetricsLoading(true);
    setMetricsError(null);
    try {
      const res = await fetch("/api/live/metrics", { headers: { accept: "text/plain" } });
      if (!res.ok) {
        setMetricsError(`HTTP ${res.status} loading /api/live/metrics`);
      } else {
        setMetricsRaw(await res.text());
      }
    } catch (err) {
      setMetricsError(err instanceof Error ? err.message : "Failed to fetch /metrics");
    } finally {
      setMetricsLoading(false);
    }
  }, [hud.mode]);

  useEffect(() => {
    if (
      open &&
      tab === "metrics" &&
      hud.mode === "live" &&
      !metricsRaw &&
      !metricsLoading &&
      !metricsError
    ) {
      void fetchMetrics();
    }
  }, [fetchMetrics, hud.mode, metricsError, metricsLoading, metricsRaw, open, tab]);

  const copyText = (key: string, text: string) => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopiedKey(key);
        globalThis.setTimeout(() => {
          setCopiedKey((prev) => (prev === key ? null : prev));
        }, 1500);
      })
      .catch(() => {});
  };

  if (!open) return null;

  const wfIdForSnippets = detail?.workflow_id ?? missions[0]?.workflow_id ?? "order-live-001";
  const curlSnippet = `# Submit a workflow event to the live cluster hub
curl -sS -X POST http://127.0.0.1:3100/api/live/live/events \\
  -H 'content-type: application/json' \\
  -d '{"family":"payment","emitter_label":"ops-cli"}'

# Inspect full durable envelope + intents + audit trail
curl -sS http://127.0.0.1:3100/api/live/admin/v1/workflows/${encodeURIComponent(wfIdForSnippets)}

# Reconcile an UnknownOutcome explicitly (never silently retried)
curl -sS -X POST http://127.0.0.1:3100/api/live/admin/v1/intents/reconcile \\
  -H 'content-type: application/json' \\
  -d '{"idempotency_key":"<KEY>","outcome":"ConfirmedNotExecuted"}'`;

  const tsSnippet = `const res = await fetch("/api/live/admin/v1/workflows/${encodeURIComponent(wfIdForSnippets)}");
const detail = await res.json();

// Check for crashed in-flight intents parked in UnknownOutcome
const unknowns = detail.intents.filter((i: { status: string }) => i.status === "UnknownOutcome");
if (unknowns.length > 0) {
  await fetch("/api/live/admin/v1/intents/reconcile", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      idempotency_key: unknowns[0].idempotency_key,
      outcome: { ConfirmedSucceeded: { output_json: '{"verified":true}' } },
    }),
  });
}`;

  const activePhase = detail?.status_tag ?? "";

  return (
    <aside className={styles.drawer} role="dialog" aria-modal="false" aria-label="Flatline Stack Inspector">
      <div className={styles.header}>
        <div className={styles.titleBlock}>
          <div className={styles.eyebrow}>
            Stack Inspector · {hud.mode === "live" ? "Live Cluster" : "WASM Sandbox"}
          </div>
          <h2 className={styles.title}>
            {detail ? detail.workflow_id : "Inspect Blood Workflow Stack"}
          </h2>
        </div>
        <button
          type="button"
          className={styles.closeBtn}
          onClick={onClose}
          aria-label="Close Stack Inspector"
        >
          ×
        </button>
      </div>

      <div className={styles.tabs} role="tablist" aria-label="Inspector views">
        {(
          [
            ["envelope", "Envelope"],
            ["statecharts", "Statecharts"],
            ["metrics", "Metrics"],
            ["code", "Code"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={`${styles.tabBtn}${tab === id ? ` ${styles.tabBtnActive}` : ""}`}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className={styles.body}>
        {tab === "envelope" && (
          <>
            <section className={styles.section}>
              <div className={styles.sectionHead}>
                <h3 className={styles.sectionTitle}>Active Workflows ({missions.length})</h3>
              </div>
              {missions.length === 0 ? (
                <p className={styles.emptyNote}>
                  No active workflow briefs yet. Spawn a mission or wait for the next frame packet.
                </p>
              ) : (
                <div className={styles.missionList}>
                  {missions.slice(0, 12).map((m) => (
                    <button
                      key={m.workflow_id}
                      type="button"
                      className={`${styles.missionChip}${hud.selectedWorkflowId === m.workflow_id ? ` ${styles.missionChipActive}` : ""}`}
                      onClick={() => onSelectWorkflow(m.workflow_id)}
                      title={`${m.workflow_type} · rev ${m.revision} · ${m.status_tag}`}
                    >
                      {m.workflow_id.slice(0, 26)}
                    </button>
                  ))}
                </div>
              )}
            </section>

            {!detail ? (
              <p className={styles.emptyNote}>
                Click any orbiting mission orb in the 3D viewport or choose a workflow chip above to
                inspect its real Blood snapshot envelope, OCC revision, DispatchTicket leases, and
                audit trail.
              </p>
            ) : (
              <>
                <section className={styles.section}>
                  <div className={styles.sectionHead}>
                    <h3 className={styles.sectionTitle}>Envelope Metadata</h3>
                    <Badge
                      tone={
                        detail.intents.some((i) => i.status === "UnknownOutcome")
                          ? "warn"
                          : detail.intents.some((i) => i.status === "DeadLetter")
                            ? "danger"
                            : "cyan"
                      }
                    >
                      {detail.status_tag}
                    </Badge>
                  </div>
                  <div className={styles.kvGrid}>
                    <div className={styles.kvCard}>
                      <div className={styles.kvLabel}>workflow_type</div>
                      <div className={styles.kvValue}>{detail.workflow_type}</div>
                    </div>
                    <div className={styles.kvCard}>
                      <div className={styles.kvLabel}>OCC revision</div>
                      <div className={styles.kvValue}>rev {detail.revision}</div>
                    </div>
                    <div className={styles.kvCard}>
                      <div className={styles.kvLabel}>intents</div>
                      <div className={styles.kvValue}>{detail.intents.length}</div>
                    </div>
                    <div className={styles.kvCard}>
                      <div className={styles.kvLabel}>audit entries</div>
                      <div className={styles.kvValue}>{detail.audits.length}</div>
                    </div>
                  </div>
                </section>

                <section className={styles.section}>
                  <h3 className={styles.sectionTitle}>
                    Activity Intents &amp; DispatchTickets ({detail.intents.length})
                  </h3>
                  {detail.intents.length === 0 ? (
                    <p className={styles.emptyNote}>No activity intents recorded for this envelope.</p>
                  ) : (
                    detail.intents.map((intent) => {
                      const isUnknown = intent.status === "UnknownOutcome";
                      const isDlq = intent.status === "DeadLetter";
                      return (
                        <div
                          key={intent.idempotency_key}
                          className={`${styles.intentCard}${isUnknown ? ` ${styles.intentCardUnknown}` : isDlq ? ` ${styles.intentCardDlq}` : ""}`}
                        >
                          <div className={styles.intentTop}>
                            <span className={styles.intentName}>{intent.activity_name}</span>
                            <Badge
                              tone={
                                isUnknown
                                  ? "warn"
                                  : isDlq
                                    ? "danger"
                                    : intent.status === "Succeeded"
                                      ? "ok"
                                      : "neutral"
                              }
                            >
                              {intent.status}
                            </Badge>
                          </div>
                          <div className={styles.intentMeta}>
                            <span>attempt={intent.attempt}</span>
                            <span>retry={intent.retry_attempt}</span>
                            <span>queue={intent.queue}</span>
                            <span>lease={intent.lease_owner || "—"}</span>
                          </div>
                          <div className={styles.intentMeta}>
                            <span>key={intent.idempotency_key}</span>
                          </div>
                          {intent.error_detail && (
                            <div className={styles.intentMeta} style={{ color: "#fda4af" }}>
                              <span>err={intent.error_detail}</span>
                            </div>
                          )}

                          {isUnknown && (
                            <div className={styles.actionRow}>
                              <button
                                type="button"
                                className={`${styles.miniBtn} ${styles.miniBtnOk}`}
                                disabled={hud.mode !== "live"}
                                title={
                                  hud.mode === "live"
                                    ? "Manually reconcile as succeeded"
                                    : "WASM sandbox auto-reconciles deterministically"
                                }
                                onClick={() =>
                                  onAction({
                                    kind: "reconcile_intent",
                                    idempotencyKey: intent.idempotency_key,
                                    outcome: "ConfirmedSucceeded",
                                    outputJson: '{"reconciled":"manual_c2"}',
                                  })
                                }
                              >
                                ConfirmedSucceeded
                              </button>
                              <button
                                type="button"
                                className={`${styles.miniBtn} ${styles.miniBtnWarn}`}
                                disabled={hud.mode !== "live"}
                                onClick={() =>
                                  onAction({
                                    kind: "reconcile_intent",
                                    idempotencyKey: intent.idempotency_key,
                                    outcome: "ConfirmedNotExecuted",
                                  })
                                }
                              >
                                ConfirmedNotExecuted
                              </button>
                              <button
                                type="button"
                                className={`${styles.miniBtn} ${styles.miniBtnDanger}`}
                                disabled={hud.mode !== "live"}
                                onClick={() =>
                                  onAction({
                                    kind: "reconcile_intent",
                                    idempotencyKey: intent.idempotency_key,
                                    outcome: "ConfirmedFailed",
                                    detail: "operator confirmed failed via C2",
                                  })
                                }
                              >
                                ConfirmedFailed
                              </button>
                            </div>
                          )}

                          {isDlq && (
                            <div className={styles.actionRow}>
                              <button
                                type="button"
                                className={`${styles.miniBtn} ${styles.miniBtnOk}`}
                                disabled={hud.mode !== "live"}
                                onClick={() =>
                                  onAction({
                                    kind: "replay_dlq",
                                    idempotencyKey: intent.idempotency_key,
                                    reason: "operator replay via Stack Inspector",
                                  })
                                }
                              >
                                Replay DeadLetter
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </section>

                <section className={styles.section}>
                  <div className={styles.sectionHead}>
                    <h3 className={styles.sectionTitle}>Raw JSON Snapshot Envelope</h3>
                    <button
                      type="button"
                      className={styles.miniBtn}
                      onClick={() => copyText("json", prettyJson(detail.state_json))}
                    >
                      {copiedKey === "json" ? "Copied" : "Copy JSON"}
                    </button>
                  </div>
                  <pre className={styles.preBox}>{prettyJson(detail.state_json)}</pre>
                </section>

                <section className={styles.section}>
                  <h3 className={styles.sectionTitle}>Audit Trail ({detail.audits.length})</h3>
                  <ul className={styles.auditList}>
                    {detail.audits.slice(-12).reverse().map((entry) => (
                      <li key={`${entry.seq}-${entry.revision}`} className={styles.auditItem}>
                        <div className={styles.auditHead}>
                          <span>
                            #{entry.seq} · {entry.kind} · {entry.event_name}
                          </span>
                          <span>rev {entry.revision}</span>
                        </div>
                        {entry.detail && <div className={styles.auditDetail}>{entry.detail}</div>}
                      </li>
                    ))}
                  </ul>
                </section>
              </>
            )}
          </>
        )}

        {tab === "statecharts" && (
          <section className={styles.section}>
            <div className={styles.sectionHead}>
              <h3 className={styles.sectionTitle}>@derive(verify.Statechart) Proofs</h3>
              {activeChartEntry && (
                <div className={styles.actionRow} style={{ marginTop: 0 }}>
                  <button
                    type="button"
                    className={styles.miniBtn}
                    onClick={() => setShowRawMermaid((v) => !v)}
                  >
                    {showRawMermaid ? "Graph View" : "Raw Mermaid"}
                  </button>
                  <button
                    type="button"
                    className={styles.miniBtn}
                    onClick={() => copyText("mermaid", activeChartEntry.mermaid)}
                  >
                    {copiedKey === "mermaid" ? "Copied" : "Copy"}
                  </button>
                </div>
              )}
            </div>

            {statecharts.length === 0 ? (
              <p className={styles.emptyNote}>
                Statecharts are loading from {hud.mode === "live" ? "the live hub" : "flatline_sim.wasm"}.
              </p>
            ) : (
              <>
                <div className={styles.missionList}>
                  {statecharts.map((chart) => (
                    <button
                      key={chart.workflow_type}
                      type="button"
                      className={`${styles.missionChip}${activeChartEntry?.workflow_type === chart.workflow_type ? ` ${styles.missionChipActive}` : ""}`}
                      onClick={() => setSelectedChart(chart.workflow_type)}
                    >
                      {chart.workflow_type}
                    </button>
                  ))}
                </div>

                {activeChartEntry && parsedChart && (
                  <>
                    {parsedChart.verdict && (
                      <p className={styles.verdictLine}>✓ {parsedChart.verdict}</p>
                    )}

                    {showRawMermaid ? (
                      <pre className={styles.preBox}>{activeChartEntry.mermaid}</pre>
                    ) : (
                      <>
                        <div className={styles.statePillGrid} aria-label="Verified states">
                          {parsedChart.states.map((st) => {
                            const isCurrent =
                              detail?.workflow_type === activeChartEntry.workflow_type &&
                              activePhase === st;
                            return (
                              <span
                                key={st}
                                className={`${styles.stateNode}${isCurrent ? ` ${styles.stateNodeActive}` : ""}`}
                              >
                                {st}
                              </span>
                            );
                          })}
                        </div>
                        <ul className={styles.edgeList}>
                          {parsedChart.edges.map((edge, idx) => (
                            <li key={`${edge.from}-${edge.to}-${idx}`} className={styles.edgeRow}>
                              <span>{edge.from}</span>
                              <span aria-hidden="true">→</span>
                              <span style={{ color: "#e6edf7" }}>{edge.to}</span>
                              {edge.event && <span className={styles.edgeEvent}>{edge.event}</span>}
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                  </>
                )}
              </>
            )}
          </section>
        )}

        {tab === "metrics" && (
          <section className={styles.section}>
            <div className={styles.sectionHead}>
              <h3 className={styles.sectionTitle}>
                {hud.mode === "live" ? "Prometheus /metrics" : "WASM Oracle Counters"}
              </h3>
              {hud.mode === "live" && (
                <div className={styles.actionRow} style={{ marginTop: 0 }}>
                  <button
                    type="button"
                    className={styles.miniBtn}
                    onClick={() => setShowRawMetrics((v) => !v)}
                  >
                    {showRawMetrics ? "Parsed" : "Raw"}
                  </button>
                  <button
                    type="button"
                    className={styles.miniBtn}
                    onClick={() => void fetchMetrics()}
                    disabled={metricsLoading}
                  >
                    {metricsLoading ? "Refreshing…" : "Refresh"}
                  </button>
                </div>
              )}
            </div>

            {hud.mode === "wasm" ? (
              <div className={styles.kvGrid}>
                <div className={styles.kvCard}>
                  <div className={styles.kvLabel}>bank_total</div>
                  <div className={styles.kvValue}>
                    {formatCompact(hud.frame?.snapshot.bank_total ?? 800_000)} / 800K
                  </div>
                </div>
                <div className={styles.kvCard}>
                  <div className={styles.kvLabel}>stock_total</div>
                  <div className={styles.kvValue}>
                    {formatCompact(
                      (hud.frame?.snapshot.stock_available ?? 0) +
                        (hud.frame?.snapshot.stock_reserved ?? 0) +
                        (hud.frame?.snapshot.stock_shipped ?? 0),
                    )}{" "}
                    / 240
                  </div>
                </div>
                <div className={styles.kvCard}>
                  <div className={styles.kvLabel}>unknown_reconciled</div>
                  <div className={styles.kvValue}>
                    {hud.frame?.snapshot.unknown_outcomes_reconciled ?? 0}
                  </div>
                </div>
                <div className={styles.kvCard}>
                  <div className={styles.kvLabel}>power_cuts_survived</div>
                  <div className={styles.kvValue}>
                    {hud.frame?.snapshot.disk_crashes_survived ?? 0}
                  </div>
                </div>
                <div className={styles.kvCard}>
                  <div className={styles.kvLabel}>dlq_replayed</div>
                  <div className={styles.kvValue}>{hud.frame?.snapshot.dlq_replayed ?? 0}</div>
                </div>
                <div className={styles.kvCard}>
                  <div className={styles.kvLabel}>double_executions</div>
                  <div className={styles.kvValue}>
                    {hud.frame?.snapshot.double_executions ?? 0}
                  </div>
                </div>
              </div>
            ) : metricsError ? (
              <p className={styles.emptyNote}>{metricsError}</p>
            ) : showRawMetrics ? (
              <pre className={styles.preBox}>{metricsRaw || "# Loading metrics…"}</pre>
            ) : (
              <>
                <div className={styles.kvGrid}>
                  <div className={styles.kvCard}>
                    <div className={styles.kvLabel}>activities_succeeded</div>
                    <div className={styles.kvValue}>
                      {formatCompact(parsedProm.totals.activitiesSucceeded)}
                    </div>
                  </div>
                  <div className={styles.kvCard}>
                    <div className={styles.kvLabel}>activities_failed</div>
                    <div className={styles.kvValue}>
                      {formatCompact(parsedProm.totals.activitiesFailed)}
                    </div>
                  </div>
                  <div className={styles.kvCard}>
                    <div className={styles.kvLabel}>reconciled_total</div>
                    <div className={styles.kvValue}>
                      {formatCompact(
                        parsedProm.totals.unknownReconciled ||
                          (hud.liveStats?.unknown_reconciled ?? 0),
                      )}
                    </div>
                  </div>
                  <div className={styles.kvCard}>
                    <div className={styles.kvLabel}>summary_series</div>
                    <div className={styles.kvValue}>{parsedProm.series.length}</div>
                  </div>
                </div>
                {parsedProm.series.length > 0 && (
                  <table className={styles.seriesTable}>
                    <thead>
                      <tr>
                        <th>Metric (buckets in Raw)</th>
                        <th style={{ textAlign: "right" }}>Value</th>
                      </tr>
                    </thead>
                    <tbody>
                      {parsedProm.series.slice(0, 60).map((s, idx) => (
                        <tr key={`${s.name}-${idx}`}>
                          <td>
                            <div style={{ color: "#dbeafe" }}>{s.name}</div>
                            {s.labels && <div style={{ color: "#64748b" }}>{s.labels}</div>}
                          </td>
                          <td className={styles.seriesValue}>{s.value}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </>
            )}
          </section>
        )}

        {tab === "code" && (
          <>
            <section className={styles.section}>
              <div className={styles.sectionHead}>
                <h3 className={styles.sectionTitle}>cURL Operator Snippet</h3>
                <button
                  type="button"
                  className={styles.miniBtn}
                  onClick={() => copyText("curl", curlSnippet)}
                >
                  {copiedKey === "curl" ? "Copied" : "Copy"}
                </button>
              </div>
              <pre className={styles.preBox}>{curlSnippet}</pre>
            </section>
            <section className={styles.section}>
              <div className={styles.sectionHead}>
                <h3 className={styles.sectionTitle}>TypeScript Integration</h3>
                <button
                  type="button"
                  className={styles.miniBtn}
                  onClick={() => copyText("ts", tsSnippet)}
                >
                  {copiedKey === "ts" ? "Copied" : "Copy"}
                </button>
              </div>
              <pre className={styles.preBox}>{tsSnippet}</pre>
            </section>
          </>
        )}
      </div>
    </aside>
  );
}
