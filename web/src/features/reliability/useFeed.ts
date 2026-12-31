import { useEffect, useState, type RefObject } from "react";
import { flowAlert, mergeFrames, summarise } from "./metrics";
import type { Frame } from "./types";

type Status = "connecting" | "live" | "offline";
export function useFeed(section?: RefObject<HTMLElement | null>) {
  const [observing, setObserving] = useState(!section);
  const [{ frames, status }, set] = useState<{ frames: Frame[]; status: Status }>({
    frames: [],
    status: "connecting",
  });
  useEffect(() => {
    let visible = !section;
    let timer = 0;
    let active: AbortController | undefined;
    let cursor = 0;
    let lastChange = 0;
    let failures = 0;
    async function refresh() {
      if (!visible || document.hidden || active) return;
      const current = new AbortController();
      active = current;
      let delay = 1000;
      const start = performance.now();
      try {
        const result = await fetch("/api/reliability" + (cursor ? "?since=" + cursor : ""), {
          signal: AbortSignal.any([current.signal, AbortSignal.timeout(3500)]),
          cache: "no-store",
        });
        if (!result.ok) throw Error("Offline");
        const incoming: Frame[] = (await result.json()).frames;
        const next = incoming.at(-1)?.sampled_ms;
        if (current.signal.aborted) return;
        if (!next || (next === cursor && start - lastChange > 5000)) throw Error("Stale sample");
        failures = 0;
        if (next === cursor) {
          // A request can arrive just before the producer emits its next second.
          // Check once more within the display buffer, without re-rendering the
          // identical sample or increasing the steady-state polling rate.
          if (start - lastChange < 1200) delay = 250;
          set((prev) => (prev.status === "live" ? prev : { ...prev, status: "live" }));
          return;
        }
        lastChange = start;
        cursor = next;
        set((prev) => ({ status: "live", frames: mergeFrames(prev.frames, incoming) }));
      } catch {
        if (current.signal.aborted) return;
        failures++;
        set((prev) => ({ ...prev, status: failures === 1 ? "connecting" : "offline" }));
        delay = failures === 1 ? 500 : failures === 2 ? 1500 : 5000;
      } finally {
        if (active === current) {
          active = undefined;
          timer = window.setTimeout(refresh, Math.max(100, delay - performance.now() + start));
        }
      }
    }
    function stop() {
      window.clearTimeout(timer);
      active?.abort();
      active = undefined;
    }
    function resume() {
      stop();
      if (visible && !document.hidden) {
        set((prev) => ({ ...prev, status: "connecting" }));
        void refresh();
      }
    }
    const observer =
      section?.current &&
      new IntersectionObserver(
        ([entry]) => {
          visible = entry.isIntersecting;
          setObserving(visible);
          resume();
        },
        { rootMargin: "250px" },
      );
    if (section?.current && observer) observer.observe(section.current);
    document.addEventListener("visibilitychange", resume);
    void refresh();
    return () => {
      stop();
      observer?.disconnect();
      document.removeEventListener("visibilitychange", resume);
    };
  }, [section]);
  const live = status === "live";
  return { frames, status, live, observing, alert: flowAlert(frames, live), ...summarise(frames) };
}
export type Feed = ReturnType<typeof useFeed>;
