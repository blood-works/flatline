import { duration, maxSampleMs } from "./metrics.ts";
import type { Frame } from "./types.ts";

export function runAge(ms: number) {
  const day = 86_400_000;
  const days = Math.floor(ms / day);
  return (days ? days + "d " : "") + duration(ms % day);
}

// Sample times are on the ERP clock. Keep holes in the trace when the portal
// misses a poll. Never infer a quiet period between unrelated ledger runs.
export function orderTrend(frames: Pick<Frame, "sampled_ms" | "started_ms" | "open">[]) {
  const last = frames.at(-1);
  if (!last) return;
  const start = last.sampled_ms - 60_000;
  const window = frames.filter(f => f.started_ms === last.started_ms && f.sampled_ms >= start);
  const peak = Math.max(...window.map(f => f.open));
  const segments: string[] = [];
  let path = "";
  for (const [i, f] of window.entries()) {
    const dt = i ? f.sampled_ms - window[i - 1].sampled_ms : 0;
    if (dt > maxSampleMs || dt <= 0) {
      if (path.includes("L")) segments.push(path);
      path = "";
    }
    const x = (f.sampled_ms - start) / 100;
    const y = 70 - 64 * (f.open / Math.max(1, peak));
    path += (path ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1);
  }
  if (path.includes("L")) segments.push(path);
  if (!segments.length) return;
  return { path: segments.join(""), peak };
}
