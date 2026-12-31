// Only aggregate counts leave the auditor. A mismatch counts an exception,
// which can involve multiple orders or several records for the same order.
export type Totals = {
  received: number;
  completed: number;
  recovered: number;
  transitions: number;
  verified: number;
  unverified: number;
  mismatches: number;
};

export type Release = Totals & {
  commit: string;
  blood: string;
  flatline: string;
  first_ms: number;
  last_ms: number;
};

export type Audit = {
  sampled_ms: number;
  started_ms: number;
  audit_started_ms: number;
  reporting: number;
  gaps: number;
  pending: number;
  overdue: number;
  lifetime: Totals;
  releases: Release[];
  more: boolean;
};

const freshnessMs = 15_000;

// A missed poll must never turn into a clean audit. Compare the two service
// clocks, since a visitor's wall clock may be wrong. A known conflict remains
// evidence even when some of the services haven't reported yet.
export function failedAuditChecks(
  audit: Audit | null | undefined,
  sample: Pick<Audit, "started_ms" | "sampled_ms"> | undefined,
) {
  if (!audit || !sample || sample.started_ms !== audit.started_ms ||
      Math.abs(sample.sampled_ms - audit.sampled_ms) > freshnessMs) return;
  const { mismatches, verified } = audit.lifetime;
  if (mismatches || (verified > 0 && audit.reporting === 11 && !audit.gaps && !audit.overdue)) {
    return mismatches;
  }
}

export function auditWarnings(data: Audit, offline: boolean, now: number) {
  const warnings: string[] = [];
  if (offline) warnings.push("The auditor is unavailable. These are its last readings.");
  else if (now - data.sampled_ms > freshnessMs) warnings.push("The last audit is more than 15 seconds old.");
  if (data.reporting < 11) warnings.push(`Only ${data.reporting} of 11 services reported.`);
  if (data.gaps > 0)
    warnings.push(`Evidence is incomplete for ${data.gaps} ${data.gaps === 1 ? "service" : "services"}.`);
  if (data.overdue > 0)
    warnings.push(`${data.overdue.toLocaleString("en-GB")} ${data.overdue === 1 ? "order has" : "orders have"} waited over a minute for evidence.`);
  if (data.lifetime.mismatches > 0) warnings.push("The auditor has recorded conflicting evidence.");
  return warnings;
}
