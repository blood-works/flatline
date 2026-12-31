import { previewUrl, useRailwayPreview } from "./railwayPreview.server.ts";
import type { Audit, Release, Totals } from "../features/reliability/history.ts";

const limit = 32 * 1024;
const clockSkew = 30_000;

function count(value: number, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) throw Error("Invalid count");
  return value;
}

function timestamp(value: number, max: number) {
  if (!value) throw Error("Invalid date");
  return count(value, max);
}

function version(value: string, baseline: boolean) {
  if (baseline && value === "") return "";
  if (typeof value !== "string" || !/^v?\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.+-]+)?$/.test(value) || value.length > 48)
    throw Error("Invalid version");
  return value;
}

function totals(raw: Totals): Totals {
  return {
    received: count(raw.received),
    completed: count(raw.completed),
    recovered: count(raw.recovered),
    transitions: count(raw.transitions),
    verified: count(raw.verified),
    unverified: count(raw.unverified),
    mismatches: count(raw.mismatches),
  };
}

function history(raw: Audit, before: number): Audit {
  const sampled_ms = timestamp(raw.sampled_ms, Date.now() + clockSkew);
  const audit_started_ms = timestamp(raw.audit_started_ms, sampled_ms + clockSkew);
  const started_ms = timestamp(raw.started_ms, audit_started_ms);
  if (
    typeof raw.more !== "boolean" ||
    !Array.isArray(raw.releases) ||
    raw.releases.length > 10 ||
    (raw.more && !raw.releases.length)
  ) throw Error("Invalid page");
  const seen = new Set<string>();
  const releases: Release[] = raw.releases.map((row) => {
    const { commit } = row;
    const baseline = commit === "baseline";
    if (typeof commit !== "string" || (!baseline && !/^[a-f0-9]{40}$/.test(commit)) || seen.has(commit))
      throw Error("Invalid release");
    seen.add(commit);
    const last_ms = timestamp(row.last_ms, sampled_ms + clockSkew);
    const first_ms = timestamp(row.first_ms, Math.min(last_ms, before - 1));
    before = first_ms;
    return {
      commit,
      first_ms,
      last_ms,
      flatline: version(row.flatline, baseline),
      blood: version(row.blood, baseline),
      ...totals(row),
    };
  });
  // Keep conflicting totals visible. A release may finish orders from an
  // earlier release and the independent audit can trail the ERP.
  return {
    sampled_ms,
    started_ms,
    audit_started_ms,
    reporting: count(raw.reporting, 11),
    gaps: count(raw.gaps, 11),
    pending: count(raw.pending),
    overdue: count(raw.overdue),
    lifetime: totals(raw.lifetime),
    releases,
    more: raw.more,
  };
}

async function readPage(response: Response, before: number) {
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw Error("History unavailable");
  }
  const reader = response.body.getReader();
  const bytes = new Uint8Array(limit);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.byteLength > limit) throw Error("History too large");
      bytes.set(value, length);
      length += value.byteLength;
    }
  } finally {
    await reader.cancel();
  }
  return history(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length))), before);
}

function historyUrl() {
  if (useRailwayPreview()) return previewUrl("history");
  const configured = process.env.FLATLINE_AUDITOR_URL;
  if (!configured) return null;
  const origin = new URL(configured);
  if (
    origin.protocol !== "http:" ||
    (!["127.0.0.1", "[::1]", "localhost"].includes(origin.hostname) &&
      !origin.hostname.endsWith(".railway.internal")) ||
    origin.username || origin.password || origin.search || origin.hash || origin.pathname !== "/"
  ) throw Error("Invalid origin");
  return new URL("/history", origin);
}

export async function auditHistory(request: Request) {
  const headers = { "cache-control": "no-store" };
  const params = new URL(request.url).searchParams;
  const before = params.get("before");
  if (
    params.size > (before === null ? 0 : 1) ||
    (before !== null && (!/^[1-9]\d{0,15}$/.test(before) || !Number.isSafeInteger(Number(before))))
  ) return Response.json({ error: "invalid_cursor" }, { headers, status: 400 });

  try {
    const url = historyUrl();
    if (!url) return Response.json(null, { headers });
    if (before !== null) url.searchParams.set("before", before);
    const response = await fetch(url, {
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(2500)]),
    });
    return Response.json(await readPage(response, before === null ? Number.MAX_SAFE_INTEGER : Number(before)), { headers });
  } catch {
    return Response.json({ error: "history_unavailable" }, { headers, status: 503 });
  }
}
