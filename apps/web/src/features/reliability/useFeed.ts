import { startTransition, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { flowAlert, summarise } from "./metrics";
import { subscribeFeed, type Snapshot } from "./state/feed";

export function useFeed(section?: RefObject<HTMLElement | null>) {
  const [observing, setObserving] = useState(!section);
  const [snapshot, set] = useState<Snapshot>({ frames: [], status: "connecting" });
  const latest = useRef(snapshot);
  useEffect(() => {
    if (!section?.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => setObserving(entry.isIntersecting),
      { rootMargin: "250px" },
    );
    observer.observe(section.current);
    return () => observer.disconnect();
  }, [section]);

  useEffect(() => {
    if (!observing) return;
    return subscribeFeed(latest.current, (next) => {
      latest.current = next;
      // Let navigation and direct input interrupt a graph update.
      if (next.status === "live") startTransition(() => set(next));
      else set(next);
    });
  }, [observing]);

  return useMemo(() => {
    const { frames, status } = snapshot;
    const live = status === "live" && observing;
    return { frames, status, live, observing, alert: flowAlert(frames, live), ...summarise(frames) };
  }, [snapshot, observing]);
}

export type Feed = ReturnType<typeof useFeed>;
