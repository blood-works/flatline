import { createContext, useContext, useEffect, type RefObject } from "react";

export const MotionState = createContext({ paused: false, toggle: () => {} });
type Paint = (delta: number, reduced: boolean) => void;

// Each visible canvas owns a clock. Time spent off screen or in another tab
// must not skip the moment the selected workflow loses its acknowledgement.
export function useAnimation(
  ref: RefObject<HTMLElement | null>,
  paint: Paint | null,
  minimumFrameMs = 0,
) {
  const { paused } = useContext(MotionState);
  useEffect(() => {
    const target = ref.current;
    if (!target || !paint) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let visible = false,
      raf = 0,
      previous = 0;

    const draw = (now: number) => {
      const dt = previous ? now - previous : 0;
      if (!previous || dt >= minimumFrameMs) {
        previous = now;
        // Preserve elapsed time on slower displays. Only cap long stalls
        // so a single dropped frame cannot skip a workflow transition.
        paint(Math.min(0.25, dt / 1000), false);
      }
      raf = requestAnimationFrame(draw);
    };
    const sync = () => {
      cancelAnimationFrame(raf);
      previous = 0;
      if (!visible || document.hidden) return;
      // Coalesce resize, font and visibility notifications into one first paint.
      if (paused || reduced.matches) paint(0, reduced.matches);
      else raf = requestAnimationFrame(draw);
    };
    const observer = new IntersectionObserver(
      ([entry]) => {
        visible = entry.isIntersecting;
        sync();
      },
      { rootMargin: "48px" },
    );
    const size = new ResizeObserver(sync);
    observer.observe(target);
    size.observe(target);
    reduced.addEventListener("change", sync);
    document.addEventListener("visibilitychange", sync);
    let disposed = false;
    void document.fonts.ready.then(() => {
      if (!disposed) sync();
    });
    return () => {
      disposed = true;
      observer.disconnect();
      size.disconnect();
      cancelAnimationFrame(raf);
      reduced.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [ref, paint, paused, minimumFrameMs]);
}
