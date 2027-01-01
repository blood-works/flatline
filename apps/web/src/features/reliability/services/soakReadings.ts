import { catchUpMs, drill, maxSampleMs } from "../metrics.ts";
import type { Frame } from "../types.ts";

// Only mark an interruption if the matching service reported it. Collapse
// consecutive down readings into one mark at the first observed failure.
export function testPauses(frames: Frame[]) {
  const pauses: { time: number; label: string }[] = [];
  const labels = { stock: "Stock", payment: "Bank", shipping: "Carrier" };
  const latest = frames.at(-1);
  if (!latest?.durable) return pauses;
  for (let i = 1; i < frames.length; i++) {
    const f = frames[i];
    if (f.started_ms !== latest.started_ms || f.sampled_ms < latest.sampled_ms - 60_000) continue;
    const stage = drill(frames, i);
    if (stage && !frames[i - 1][stage].down) pauses.push({ time: f.sampled_ms, label: labels[stage] });
  }
  return pauses;
}

// Sample times are on the ERP clock. Keep holes in the trace when the portal
// misses a poll. Never infer a quiet period between unrelated ledger runs.
export function orderTrend(frames: Pick<Frame, "sampled_ms" | "started_ms" | "open">[]) {
  const last = frames.at(-1);
  if (!last) return;
  const start = last.sampled_ms - 60_000;
  // Keep enough points left of the visible minute for the compositor to
  // sweep through a delayed reading. The displayed peak covers only 60s.
  const samples = frames.filter(f => f.started_ms === last.started_ms && f.sampled_ms >= start - catchUpMs);
  const peak = Math.max(...samples.filter(f => f.sampled_ms >= start).map(f => f.open));
  const segments: string[] = [];
  const areas: string[] = [];
  let path = "";
  let first = "", end = "";
  function close() {
    if (path.includes("L") && Number(end) >= 0) {
      segments.push(path);
      areas.push(path + "V70H" + first + "Z");
    }
    path = "";
  }
  for (const [i, f] of samples.entries()) {
    const dt = i ? f.sampled_ms - samples[i - 1].sampled_ms : 0;
    if (dt > maxSampleMs || dt <= 0) close();
    end = ((f.sampled_ms - start) / 100).toFixed(1);
    if (!path) first = end;
    const y = 70 - 64 * Math.min(1, f.open / Math.max(1, peak));
    path += (path ? "L" : "M") + end + " " + y.toFixed(1);
  }
  close();
  if (!segments.length) return;
  return { path: segments.join(""), area: areas.join(""), peak };
}
