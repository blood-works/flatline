import { useEffect, useState } from "react";
import { pollWhileVisible } from "../../../global/pollWhileVisible";
import type { Audit } from "../history";
import { historyPath, readAudit } from "../services/readings";

type Result = { data?: Audit | null; offline: boolean; page: number; now: number };

// Auditor availability and chronology are independent of the ERP.
export function useHistory(page = 0, enabled = true) {
  const [read, set] = useState<Result>({ offline: false, page, now: 0 });
  useEffect(() => !enabled ? undefined : pollWhileVisible({
    load: (signal) => readAudit(page, signal),
    publish(data) {
      set({ data, offline: false, page, now: Date.now() });
      return data === null ? null : 5000;
    },
    failed() {
      set((last) => ({ data: last.page === page ? last.data : undefined, offline: true, page, now: Date.now() }));
      return 5000;
    },
  }), [page, enabled]);
  return { ...read, path: historyPath(page), changing: read.page !== page };
}
