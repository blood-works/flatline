import { historyUrl } from "./railway/config.server.ts";
import { feedResponse, fetchFeed, invalidCursor, readFeed, record } from "./railway/feed.server.ts";
import type { Audit, Release, Totals } from "../features/reliability/history.ts";

const limit = 32 * 1024;
const clockSkew = 30_000;

function count(value: unknown, max = Number.MAX_SAFE_INTEGER) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > max) throw Error("Invalid count");
  return value;
}

function timestamp(value: unknown, max: number) {
  if (!value) throw Error("Invalid date");
  return count(value, max);
}

function version(value: unknown, baseline: boolean) {
  if (baseline && value === "") return "";
  if (typeof value !== "string" || !/^v?\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.+-]+)?$/.test(value) || value.length > 48)
    throw Error("Invalid version");
  return value;
}

function totals(value: unknown): Totals {
  const raw = record(value);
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

function history(raw: Record<string, unknown>, before: number): Audit {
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
  const releases: Release[] = raw.releases.map((value: unknown) => {
    const row = record(value);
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

export async function auditHistory(request: Request) {
  const params = new URL(request.url).searchParams;
  const before = params.get("before");
  if (
    params.size > (before === null ? 0 : 1) ||
    (before !== null && (!/^[1-9]\d{0,15}$/.test(before) || !Number.isSafeInteger(Number(before))))
  ) return invalidCursor();

  return feedResponse("history_unavailable", async () => {
    const url = historyUrl();
    if (!url) return null;
    if (before !== null) url.searchParams.set("before", before);
    const response = await fetchFeed(request, url, 2_500);
    return history(await readFeed(response, limit), before === null ? Number.MAX_SAFE_INTEGER : Number(before));
  });
}
