"use client";

import { useSyncExternalStore } from "react";
import type { HudSnapshot } from "../../engine/contracts.ts";
import type { SimController } from "../../engine/simController.ts";

const SSR_HUD_SNAPSHOT: HudSnapshot = {
  mode: "wasm",
  scenario: "CommsBlackout",
  seed: 1,
  speed: 1,
  paused: false,
  connected: false,
  backendAvailable: true,
  error: null,
  frame: null,
  liveStats: null,
  selectedWorkflowId: null,
  inspectedWorkflow: null,
  highlightedServiceId: null,
  statecharts: [],
  recentVisualEvents: [],
  challenge: { spawned: false, crashed: false, shielded: false, conserved: false },
  lastUpdatedMs: 0,
};

export function useSimHud(controller: SimController): HudSnapshot {
  return useSyncExternalStore(
    (onStoreChange) => controller.subscribeHud(onStoreChange),
    () => controller.getHudSnapshot(),
    () => SSR_HUD_SNAPSHOT,
  );
}

export function formatUptime(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const hh = String(hrs).padStart(2, "0");
  const mm = String(mins).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export function formatCompact(value: number): string {
  if (!Number.isFinite(value)) return "0";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 10_000) return `${(value / 1_000).toFixed(1)}K`;
  return Math.round(value).toLocaleString("en-US");
}

export interface ParsedPrometheusSeries {
  name: string;
  labels: string;
  value: string;
}

export interface PrometheusSummary {
  series: ParsedPrometheusSeries[];
  totals: {
    activitiesSucceeded: number;
    activitiesFailed: number;
    transitions: number;
    unknownReconciled: number;
    dlqReplayed: number;
    hasAny: boolean;
  };
}

export function parsePrometheusText(raw: string): PrometheusSummary {
  const series: ParsedPrometheusSeries[] = [];
  let activitiesSucceeded = 0;
  let activitiesFailed = 0;
  let transitions = 0;
  let unknownReconciled = 0;
  let dlqReplayed = 0;

  const lines = raw.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = trimmed.match(/^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{[^}]*\})?\s+([^\s]+)(?:\s+.*)?$/);
    if (!match) continue;
    const name = match[1];
    const labels = match[2] ?? "";
    const value = match[3];
    const numeric = Number(value);

    if (Number.isFinite(numeric)) {
      if (name.includes("activity_duration_seconds_count") || name.includes("activities_total")) {
        if (labels.includes('status="Succeeded"')) activitiesSucceeded += numeric;
        else if (labels.includes('status="Failed"') || labels.includes('status="DeadLetter"')) {
          activitiesFailed += numeric;
        }
      } else if (name.includes("transition") && name.endsWith("_total")) {
        transitions += numeric;
      } else if (name.includes("reconcil") && name.endsWith("_total")) {
        unknownReconciled += numeric;
      } else if (name.includes("replay") && name.endsWith("_total")) {
        dlqReplayed += numeric;
      }
    }

    // Keep histogram _bucket lines in Raw view so counters, totals, _count, and _sum stay visible.
    if (!name.endsWith("_bucket")) {
      series.push({ name, labels, value });
    }
  }

  series.sort((a, b) => {
    const rank = (metricName: string) =>
      metricName.endsWith("_total") ? 0 : metricName.endsWith("_count") || metricName.endsWith("_sum") ? 1 : 2;
    const diff = rank(a.name) - rank(b.name);
    return diff !== 0 ? diff : a.name.localeCompare(b.name);
  });

  return {
    series,
    totals: {
      activitiesSucceeded: Math.round(activitiesSucceeded),
      activitiesFailed: Math.round(activitiesFailed),
      transitions: Math.round(transitions),
      unknownReconciled: Math.round(unknownReconciled),
      dlqReplayed: Math.round(dlqReplayed),
      hasAny: series.length > 0,
    },
  };
}
