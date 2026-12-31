import type { ChartKind } from "./timeline.ts";
import type { Family, Fleet, openScenarios } from "./model.ts";
import { evidence } from "./evidence.ts";

export type ChartLoader = ReturnType<typeof createChartLoader>;

function isNative(kind: ChartKind): kind is Family {
  return kind !== "stock" && kind !== "enrichment";
}

// One loader per mounted page. No fetches until a chart enters its margin.
// Synthetic examples can run even if the native module or WASM fails.
export function createChartLoader(kinds: ChartKind[], signal: AbortSignal) {
  let traffic: Promise<Fleet> | undefined;
  let scenarios: ReturnType<typeof openScenarios> | undefined;

  async function native(family: Family) {
    const { openScenarios } = await import("./model.ts");
    scenarios ??= openScenarios(kinds.filter(isNative), signal);
    const { run, recorded } = await scenarios;
    return { variants: await run(family), source: recorded ? "recorded" : "wasm" } as const;
  }

  async function prepare(kind: ChartKind) {
    signal.throwIfAborted();
    const [controller, fleet, simulation] = await Promise.all([
      import("./controller.ts"),
      (traffic ??= evidence<Fleet>("traffic", signal)),
      isNative(kind) ? native(kind) : null,
    ]);
    signal.throwIfAborted();
    return {
      source: simulation?.source ?? "illustrative",
      createChart: controller.chartFactory(kind, fleet, simulation?.variants),
    } as const;
  }

  // A remounted chart gets a new clock and canvas but keeps its original trace.
  const charts = new Map<ChartKind, ReturnType<typeof prepare>>();
  return async (kind: ChartKind) => {
    signal.throwIfAborted();
    if (!charts.has(kind)) charts.set(kind, prepare(kind));
    return charts.get(kind)!;
  };
}
