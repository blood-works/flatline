/** Independent, closed list of required release scenarios in the fault harness. */

export type StoreName = "sqlite" | "pg";
export type CaseId = string | number;
export type FaultRow = readonly [StoreName, string, CaseId];

// Do not generate this list from the test loops. A dropped case must be visible.
export const REQUIRED: Readonly<Record<string, readonly CaseId[]>> = {
  journal: ["candidate", "historical"],
  legacy_collision: ["Pending", "Processed"],
  submission: ["partial", "cancelled"],
  lease_boundary: ["historical"],
  "retry-and-lease": ["historical"],
  catalogue: ["candidate", "historical"],
  payment_commit: ["aborted", "race", "lost"],
  completion: [255, 256, 257, "delayed", "lost"],
  children: ["report-first", "completion-first", "late", "conflicts"],
  wait_registration: ["before", "during", "after", "cut-pending", "cut-arrival"],
  active_wake: ["settled", "stopped"],
  three_way: [
    "payment/cancel/timeout",
    "payment/timeout/cancel",
    "cancel/payment/timeout",
    "cancel/timeout/payment",
    "timeout/payment/cancel",
    "timeout/cancel/payment",
  ],
  compensation: ["success", "one-step", "uncertain", "failed", "legacy"],
  restore: [1, 11],
};

export const RELEASE: readonly FaultRow[] = Object.freeze(
  (["sqlite", "pg"] as const).flatMap((store) =>
    Object.entries(REQUIRED).flatMap(([group, cases]) =>
      cases.map((caseId): FaultRow => Object.freeze([store, group, caseId])),
    ),
  ),
);

function rowKey(row: FaultRow): string {
  return JSON.stringify(row);
}

const RELEASE_KEYS = new Set(RELEASE.map(rowKey));

export function requiredFor(
  live: boolean,
  historical: boolean,
  boundaries: boolean,
  restore: boolean,
): FaultRow[] {
  return RELEASE.filter(([store, group, caseId]) => {
    if (!live && store === "pg") return false;
    if (
      !historical &&
      (group === "legacy_collision" ||
        group === "submission" ||
        caseId === "historical" ||
        caseId === "legacy")
    ) {
      return false;
    }
    if (!restore && group === "restore") return false;
    if (
      !boundaries &&
      ![
        "journal",
        "submission",
        "lease_boundary",
        "retry-and-lease",
        "legacy_collision",
        "restore",
      ].includes(group)
    ) {
      return false;
    }
    return true;
  });
}

export function verify(
  observed: readonly FaultRow[],
  requested: readonly FaultRow[],
  release: boolean,
): void {
  const requestedKeys = new Set(requested.map(rowKey));
  if (
    release &&
    (requestedKeys.size !== RELEASE_KEYS.size ||
      [...requestedKeys].some((k) => !RELEASE_KEYS.has(k)))
  ) {
    throw new Error("A release requires both stores and every scenario");
  }
  if (requestedKeys.size === 0 || [...requestedKeys].some((k) => !RELEASE_KEYS.has(k))) {
    throw new Error("Empty or unknown selection");
  }
  const seenKeys = new Set(observed.map(rowKey));
  if (seenKeys.size !== observed.length) {
    throw new Error("Duplicate result in fault verdict");
  }
  const missing = [...requestedKeys].filter((k) => !seenKeys.has(k));
  const unexpected = [...seenKeys].filter((k) => !requestedKeys.has(k));
  if (missing.length > 0 || unexpected.length > 0) {
    throw new Error(
      `Incomplete fault verdict. Missing [${missing.join(", ")}]. Unexpected [${unexpected.join(", ")}].`,
    );
  }
}

export function passed(
  observed: FaultRow[],
  url: string | null | undefined,
  group: string,
  caseValue: CaseId | readonly string[],
  evidence: Record<string, unknown> = {},
): void {
  const store: StoreName = url ? "pg" : "sqlite";
  const normalizedCase: CaseId = Array.isArray(caseValue) ? caseValue.join("/") : (caseValue as CaseId);
  observed.push([store, group, normalizedCase]);
  console.log(JSON.stringify({ store, scenario: group, case: normalizedCase, ...evidence }));
}
