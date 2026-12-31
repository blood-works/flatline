import { sites, stages, type Frame } from "./types.ts";

export const maxSampleMs = 1500;
export const orderCapacity = 50_000;

// A responsive metrics endpoint does not imply that any orders are completing.
// Compare cumulative totals in simulator time, never the visitor's wall clock.
export function flowAlert(frames: Frame[], live: boolean) {
  const latest = frames.at(-1);
  if (!live || !latest?.open) return;
  for (let i = frames.length - 2; i >= 0; i--) {
    const prior = frames[i];
    if (!prior.open || prior.started_ms !== latest.started_ms || prior.completed !== latest.completed)
      break;
    if (latest.sampled_ms - prior.sampled_ms >= 10_000) return "Order flow stalled";
  }
  if (latest.open >= orderCapacity) return "Intake paused";
}
export const location = { manchester: "Manchester", rotterdam: "Rotterdam", leipzig: "Leipzig" };
export const service = { stock: "Stock", payment: "Payment", shipping: "Carrier" };
export const digits = (value: number | undefined) =>
  value === undefined ? "—" : value.toLocaleString("en-GB");
export const utc = (ms: number) => new Date(ms).toISOString().slice(11, 19);
export function duration(ms: number) {
  const s = Math.floor(ms / 1000);
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

// Replace the window on restart. Never average across missing samples.
export function mergeFrames(previous: Frame[], incoming: Frame[]) {
  const last = incoming.at(-1);
  if (!last) throw Error("Empty feed");
  // Two extra observations keep the left edge of the scrolling minute covered.
  const keep = previous.filter(
    (f) =>
      f.started_ms === last.started_ms &&
      f.sampled_ms < incoming[0].sampled_ms &&
      f.sampled_ms >= last.sampled_ms - 63000,
  );
  return keep.concat(incoming).slice(-63);
}

export function summarise(frames: Frame[]) {
  const frame = frames.at(-1);
  const previous = frames.at(-2);
  const dt = frame && previous ? frame.sampled_ms - previous.sampled_ms : 0;
  const rate = (get: (data: Frame) => number) => {
    if (!frame || !previous || dt <= 0 || dt > maxSampleMs || previous.started_ms !== frame.started_ms)
      return;
    const diff = get(frame) - get(previous);
    if (diff >= 0) return Math.round((diff * 1000) / dt);
  };
  function traffic(key: "stock" | "payment" | "shipping") {
    const current = frame?.[key];
    const measured = current?.partnerReceived !== undefined;
    const sameSource = measured === (previous?.[key].partnerReceived !== undefined);
    return {
      measured,
      requests: current?.partnerReceived ?? current?.sent,
      replies: current?.partnerReplied ?? current?.replies,
      // Never subtract an ERP attempt total from a partner receipt total.
      incoming: sameSource ? rate((f) => f[key].partnerReceived ?? f[key].sent) : undefined,
      outgoing: sameSource ? rate((f) => f[key].partnerReplied ?? f[key].replies) : undefined,
    };
  }
  const partners = {
    stock: traffic("stock"),
    payment: traffic("payment"),
    shipping: traffic("shipping"),
  };
  const total = (get: (d: Frame[(typeof sites)[number]]) => number) =>
    frame ? sites.reduce((v, name) => v + get(frame[name]), 0) : undefined;
  const unbalanced =
    frame &&
    sites.some((site) => {
      const d = frame[site];
      return d.inbound !== d.available + d.reserved + d.shipped;
    });
  const waiting = frame && stages.reduce((n, key) => n + frame[key].waiting, 0);
  const queued = frame && stages.reduce((n, key) => n + frame[key].queued, 0);
  const fault = frame && stages.find((key) => frame[key].down);
  const recentlyUp =
    frame && stages.find((k) => frames.some((f) => f.sampled_ms > frame.sampled_ms - 5000 && f[k].down));
  const accounted =
    frame &&
    frame.missing === 0 &&
    frame.duplicates === 0 &&
    frame.web + frame.marketplace + frame.trade === frame.received &&
    frame.completed + frame.open === frame.received &&
    frame.open === (waiting ?? 0) + (queued ?? 0);
  const backlog = frames.slice(-36);
  const peak = Math.max(10, ...backlog.flatMap((sample) => stages.map((k) => sample[k].queued)));
  return {
    frame,
    rate,
    partners,
    total,
    waiting,
    queued,
    fault,
    recentlyUp,
    accounted,
    unbalanced,
    backlog,
    peak,
  };
}
export type Summary = ReturnType<typeof summarise>;
