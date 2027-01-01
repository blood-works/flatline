import { useContext, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { MotionState } from "../../../global/useAnimation";
import { createSweep } from "../strip";

// Observe the fixed viewport, not the track as it moves past the edges.
export function useChartMotion(plot: RefObject<HTMLElement | null>, rootMargin = "160px") {
  const { paused } = useContext(MotionState);
  const [moving, setMoving] = useState(true);
  useLayoutEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let visible = true;
    const sync = () => setMoving(visible && !document.hidden && !reduced.matches);
    const observer = new IntersectionObserver(
      ([entry]) => {
        visible = entry.isIntersecting;
        sync();
      },
      { rootMargin },
    );
    observer.observe(plot.current!);
    document.addEventListener("visibilitychange", sync);
    reduced.addEventListener("change", sync);
    sync();
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", sync);
      reduced.removeEventListener("change", sync);
    };
  }, [rootMargin]);

  return moving && !paused;
}

export function useSweep(time: number, moving: boolean) {
  const strip = useRef<HTMLDivElement>(null);
  const sweep = useRef<ReturnType<typeof createSweep> | null>(null);
  useLayoutEffect(() => {
    const motion = createSweep(strip.current!);
    sweep.current = motion;
    return motion.cancel;
  }, []);

  // On a missed poll let the remaining measured bars glide into place.
  // Offline status alone must never seek to the end of the data.
  useLayoutEffect(() => {
    sweep.current!.update(time, !moving);
  }, [time, moving]);

  return strip;
}
