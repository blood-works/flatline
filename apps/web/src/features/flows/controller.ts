import type { Fleet, FlowRun } from "./model.ts";
import { context, num, timeline, integration, type ChartKind, type ChartRun } from "./timeline.ts";
import { scene } from "./renderer.ts";
export type { ChartKind };

export type Status = {
  message: string;
  tone: string;
  balances: string[];
  animate: boolean;
};
export function chartFactory(family: ChartKind, fleet: Fleet, runs?: FlowRun[]) {
  return (canvas: HTMLCanvasElement, update: (value: Status) => void) => {
    const ctx = canvas.getContext("2d");
    const variants: ChartRun[] | undefined =
      family === "stock" || family === "enrichment" ? [integration(family)] : runs;
    if (!ctx || !variants) return null;
    const paint = scene(canvas, ctx, fleet);
    const story = timeline(variants[0]);
    let now = 0,
      previous = -1;
    return (dt: number, reduced: boolean) => {
      now += dt;
      const r = variants[Math.floor(now / story.total) % variants.length];
      const pose = story.at(now, dt, reduced);
      paint(r, pose);
      if (previous === pose.index) return;
      previous = pose.index;
      canvas.dataset.rendered = "true";
      const values = "steps" in r ? r.steps[pose.index].values : r.history[pose.index].balances;
      update({
        message:
          "steps" in r ? r.steps[pose.index].message : context(r, r.history[pose.index], pose.where),
        tone: pose.where === 5 ? "incident" : pose.recover ? "resolved" : "",
        balances: values.map((n, j) => num(n) + (family === "document" && j < 2 ? "%" : "")),
        animate: !reduced,
      });
    };
  };
}
