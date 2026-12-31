import { exampleSteps, type ExampleStep } from "./examples.ts";
import type { Family, FlowRun, Frame } from "./model.ts";

// Main path 0–4, held outcome 5, reconciliation 6. The timeline compresses
// uneventful ticks while preserving the exact order of the verification steps.
export const picking = 7,
  packing = 8,
  capture = 9;
export const phases: Record<Family, Record<string, number>> = {
  supply: { Reserving: 1, Authorizing: 2, Shipping: 3, Completed: 4 },
  shop: { Reserving: 1, Authorizing: 2, Shipping: 3, Completed: 4 },
  trade: { Debiting: 1, Crediting: 2, Clearing: 3, Settled: 4 },
  document: { OcrFast: 0, OcrFallback: 1, HumanReview: 2, Indexing: 3, Indexed: 4 },
  batch: { Ingesting: 0, WaitingBarrier: 2, Converged: 4 },
};

export type Pose = {
  dt: number;
  age: number;
  index: number;
  where: number;
  prev: number;
  onChange: ReadonlySet<number>;
  took: (from: number, to: number) => boolean;
  recover: boolean;
  reduced: boolean;
};
export const num = (value: number) => value.toLocaleString("en-GB");
const cash = (x: number) => num(x) + " units";
export function context(r: FlowRun, f: Frame, point: number) {
  if (point === 5)
    return {
      supply: "Stock changed, but the reply never arrived.",
      trade: "The debit went through. Its reply didn’t.",
      shop: "Parcel collected. No carrier reply.",
      document: "Worker stopped. Index entry unconfirmed.",
      batch: "Job 2 stopped. The others continue.",
    }[r.family];
  if (point === 6)
    return {
      supply: "Reservation found. No second request needed.",
      trade: "The ledger confirms one debit. No retry needed.",
      shop: "Carrier confirms collection. No second shipment.",
      document: "No entry found. Retry the write.",
      batch: "Job 2 never ran. Retry it safely.",
    }[r.family];
  if (r.batch && point === 2) {
    const count = f.completedChildren.length;
    if (f.flags.retried) return "Retrying job 2 with three results saved.";
    if (!count) return "Four jobs run independently.";
    return count + " of 4 results saved.";
  }
  if (r.document && point === 4) return "The write succeeded. The reviewer only had to approve it once.";
  if (r.batch && point === 4) return "All four results are in. Only job 2 needed a retry.";
  if (r.document || r.batch) return r.describe(f)[0] + ".";
  if (r.trade)
    return [
      "Both tickets agree on " + r.qty + " QNT at " + r.price + " units.",
      "The buyer authorises " + cash(r.input.amount) + ".",
      "The seller can now be credited safely.",
      "Funds stay in clearing until settlement is confirmed.",
      "The seller received " + cash(r.input.amount) + ". The trade is balanced.",
    ][point];
  if (r.shop && point === picking) return "Scanning both items against the order.";
  if (r.shop && point === packing) return "Both items go into one parcel.";
  if (r.shop && point === capture) return "Confirmed dispatch releases the " + r.amount + " payment.";
  if (r.shop)
    return [
      "The ERP receives the same " + r.market + " order twice and accepts it once.",
      "Reserving " + r.qty + " items.",
      "Authorising the card payment.",
      "The parcel is ready for the carrier.",
      "One parcel sent. The ERP returns tracking to " + r.market + ".",
    ][point];
  return [
    "A repair centre orders three parts.",
    "Checking warehouse stock.",
    "Authorising payment.",
    "Preparing the parts for dispatch.",
    "Three parts shipped. The other " + num(f.balances[0]) + " are still available.",
  ][point];
}

function phase(r: FlowRun, f: Frame) {
  if (f.held || (f.flags.authorisedProbe && !f.flags.verified)) return 5;
  if (f.flags.verified && !r.history[f.index - 1]?.flags.verified) return 6;
  if (r.shop) {
    if (f.step === 8 || f.step === "pick") return picking;
    if (f.step === "pack") return packing;
    if (f.step === "capture") return capture;
  }
  if (r.batch && f.phase === "WaitingBarrier") return f.balances[1] === r.qty ? 3 : f.tick <= 5 ? 1 : 2;
  return phases[r.family][f.phase] ?? 0;
}

function duration(run: FlowRun, node: number) {
  // The marker moves in under half a second. Keep the outcome on screen
  // long enough to read before the next record enters.
  switch (node) {
    case 0:
      if (run.shop) return 2.35;
      break;
    case 1:
      if (run.supply || run.shop) return 1;
      break;
    case 5:
      return run.trade ? 1.75 : 1.4;
    case 6:
      return run.trade ? 1.85 : 1.45;
    case 4:
      return 2.85;
    case 2:
      if (run.batch) return 2.5;
  }
  return run.trade ? 1.7 : 1.35;
}

export type ChartRun = FlowRun | { family: "stock" | "enrichment"; steps: ExampleStep[] };
export type ChartKind = ChartRun["family"];
export function integration(family: "stock" | "enrichment") {
  // Map the two application machines onto the same fault (5), recovery (6)
  // and terminal (4) symbols as the engine traces.
  const ids = family === "stock" ? [0, 1, 5, 6, 2, 3] : [0, 1, 2, 3, 5, 6, 7, 4];
  const steps = exampleSteps(family).map((step) => ({ ...step, node: ids[step.node] }));
  // Display the handoff and its destination for the same notification.
  if (family === "stock")
    steps.push({
      ...steps[steps.length - 1],
      node: 4,
      message: "Two filters reserved. One pick request sent.",
    });
  return { family, steps };
}

export function timeline(run: ChartRun) {
  const points: { where: number; span: number; indices: number[]; seen: Set<number> }[] = [];
  const frames =
    "steps" in run
      ? run.steps.map((step, index) => ({
          index,
          where: step.node,
          span: step.node === 4 ? 2.3 : step.message.length > 39 ? 1.8 : 1.35,
        }))
      : run.history.map((frame) => {
          const where = phase(run, frame);
          return { index: frame.index, where, span: duration(run, where) };
        });
  for (const frame of frames) {
    const where = frame.where,
      last = points.at(-1);
    if (last?.where === where) last.indices.push(frame.index);
    else
      points.push({
        where,
        span: frame.span,
        indices: [frame.index],
        seen: new Set(last?.seen).add(where),
      });
    // The supply trace includes unrelated orders for the same SKU after dispatch.
    if (run.family === "supply" && where === 4) break;
  }
  const total = points.reduce((sum, p) => sum + p.span, 0);
  function at(now: number, dt: number, reduced: boolean): Pose {
    let t = now % total,
      i = 0;
    while (i < points.length - 1 && t >= points[i].span) {
      t -= points[i].span;
      i++;
    }
    if (reduced) {
      i = points.length - 1;
      t = points[i].span;
    }
    const p = points[i];
    const index = p.indices[Math.min(p.indices.length - 1, Math.floor((t / p.span) * p.indices.length))];
    return {
      dt,
      age: reduced ? 3 : t,
      index,
      where: p.where,
      prev: i ? points[i - 1].where : now >= total ? 4 : -1,
      onChange: p.seen,
      // A recovered workflow may reach the same state by a different route.
      took: (from, to) =>
        points.some((point, j) => j > 0 && j <= i && point.where === to && points[j - 1].where === from),
      recover: p.seen.has(6),
      reduced,
    };
  }
  return { total, points, at };
}
