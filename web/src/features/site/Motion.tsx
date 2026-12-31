import { useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { Icon } from "./Icon";
import * as painters from "./artwork";
import { MotionState, useAnimation } from "./useAnimation";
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

export function Artwork({ kind }: { kind: keyof typeof painters }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const draw = useMemo(() => {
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
      painters[kind](ctx, w, h, time);
    };
  }, [kind]);
  useAnimation(ref, draw, kind === "river" ? 15 : 24);
  return <canvas data-art={kind} ref={ref} aria-hidden="true" />;
}
