import { prepareFlows, type Family } from "./model";
import { context, num, timeline, integration, type ChartKind, type ChartRun } from "./timeline";
import { scene } from "./renderer";
export type { ChartKind };

export type Status = {
  message: string;
  tone: string;
  balances: string[];
  animate: boolean;
};
export async function loadCharts(families: ChartKind[], signal: AbortSignal) {
  const native = families.filter((k): k is Family => k !== "stock" && k !== "enrichment");
  const { runs, fleet, recorded } = await prepareFlows(native, signal);
  signal.throwIfAborted();
  function createChart(family: ChartKind, canvas: HTMLCanvasElement, update: (value: Status) => void) {
    const ctx = canvas.getContext("2d");
    const variants: ChartRun[] | undefined =
      family === "stock" || family === "enrichment" ? [integration(family)] : runs[family];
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
  }
  return { recorded, createChart };
}
