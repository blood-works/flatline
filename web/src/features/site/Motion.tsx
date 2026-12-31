import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Icon } from "../../components/Icon";
import type { Painter } from "./artwork";
import { whenNear } from "../../utils/whenNear";
import { MotionState, useAnimation } from "../../global/useAnimation";
import "./motion.css";

export function MotionPage({ page, children }: { page: "index" | "sponsor"; children: ReactNode }) {
  const [paused, setPaused] = useState(false);
  const value = useMemo(() => ({ paused, toggle: () => setPaused((p) => !p) }), [paused]);
  return (
    <MotionState.Provider value={value}>
      <div className={paused ? page + " stopped" : page}>{children}</div>
    </MotionState.Provider>
  );
}

export function PauseAnimations() {
  const { paused, toggle } = useContext(MotionState);
  const label = paused ? "Play animations" : "Pause animations";
  return (
    <div className="pause">
      <button type="button" className="motion" aria-label={label} title={label} onClick={toggle}>
        <Icon name={paused ? "play" : "pause"} />
      </button>
    </div>
  );
}

// The landing page provides its first-frame painter synchronously. Other
// routes never import the river, and the stack downloads only near its canvas.
type ArtworkProps = { kind: "river"; paint: Painter } | { kind: "stack"; paint?: never };

export function Artwork({ kind, paint }: ArtworkProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [stack, setStack] = useState<Painter>();
  useEffect(() => {
    if (kind !== "stack" || !ref.current || stack) return;
    let active = true;
    const stop = whenNear(ref.current, () => {
      import("./artwork")
        .then(({ stack }) => {
          if (active) setStack(() => stack);
        })
        .catch((error) => {
          if (active) console.error("Unable to load the stack artwork", error);
        });
    });
    return () => {
      active = false;
      stop();
    };
  }, [kind, stack]);
  const painter = paint ?? stack;
  const draw = useMemo(() => {
    if (!painter) return null;
    let time = 0.75;
    return (dt: number) => {
      const canvas = ref.current;
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx) return;
      const w = canvas.clientWidth,
        h = canvas.clientHeight;
      if (!w || !h) return;
      const scale = Math.min(1.6, window.devicePixelRatio || 1);
      const width = Math.round(w * scale),
        height = Math.round(h * scale);
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      time += dt;
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      painter(ctx, w, h, time);
    };
  }, [painter]);
  useAnimation(ref, draw, kind === "river" ? 15 : 24);
  return <canvas data-art={kind} ref={ref} aria-hidden="true" />;
}
