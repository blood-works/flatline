import { createContext, useEffect, useState, type ReactNode } from "react";
import { pollWhileVisible } from "../../../global/pollWhileVisible";
import type { DeploymentInfo } from "../deployment";
import { readDeployment } from "../services/readings";

type Observation = { data?: DeploymentInfo; previous?: DeploymentInfo; stale: boolean; disabled?: boolean };
export const Observed = createContext<Observation>({ stale: false });

// Scoped to the active page. The badge, service map and headline share one reading.
export function DeploymentProvider({ children, enabled = true }: { children: ReactNode; enabled?: boolean }) {
  const [info, update] = useState<Observation>({ stale: false });
  useEffect(() => {
    if (!enabled) return;
    return pollWhileVisible({
      load: readDeployment,
      publish(data) {
        if (data === null) {
          update({ stale: false, disabled: true });
          return null;
        }
        update((last) => ({ data, previous: last.stale ? undefined : last.data, stale: false }));
        return 5000;
      },
      failed() {
        update((last) => ({ data: last.data, stale: true }));
        return 5000;
      },
    });
  }, [enabled]);
  return <Observed.Provider value={info}>{children}</Observed.Provider>;
}
