import { drill, maxSampleMs, service } from "./metrics.ts";
import { stages, type Frame } from "./types.ts";

export const minute = 60_000;

// Keep the drawing on the same coordinate grid across ordinary packet arrivals.
// Only the parent layer moves. Bars retain their sub-pixel position on the grid.
export const origin = (time: number) => Math.floor(time / minute) * minute - minute;

export function history(frames: Frame[]) {
  const last = frames.at(-1);
  if (!last) return [];
  const start = origin(last.sampled_ms);
  return frames.slice(1).flatMap((sample, i) => {
    const before = frames[i];
    const ms = sample.sampled_ms - before.sampled_ms;
    if (before.started_ms !== last.started_ms || ms <= 0) return [];
    const rate = (name: "completed" | "received" | "recovered") =>
      ((sample[name] - before[name]) * 1000) / ms;
    const completed = rate("completed"),
      received = rate("received"),
      recovered = rate("recovered");
    // Leave holes for missed one-second samples. A catch-up average would hide stalls.
    const gap =
      ms > maxSampleMs || completed < 0 || received < 0 || recovered < 0 || recovered > completed;
    const left = (before.sampled_ms - start) / minute;
    const right = (sample.sampled_ms - start) / minute;
    const down = stages
      .filter((key) => sample[key].down)
      .map((key) => service[key])
      .join(", ");
    return [{ left, right, time: sample.sampled_ms, completed, received, recovered, down, gap, test: !!drill(frames, i + 1) }];
  });
}

// The time at the right edge is independent of the one-second polling cadence.
// Run one sample behind so each bar can slide in after it has been measured.
// Never extrapolate past the last real observation.
export function createSweep() {
  const buffer = 1600;
  let lag = 0,
    last = 0,
    speed = 1,
    step = 0,
    goal = 0;
  return {
    update(time: number, target: number) {
      lag += time - last;
      if (!last || time < last || lag > 3500) {
        lag = buffer;
        step = target;
      }
      if (last !== time) {
        // Spread network jitter over several seconds, never a single frame.
        speed = 1 + Math.max(-0.15, Math.min(0.15, (lag - buffer) / 4000));
      }
      last = time;
      goal = target;
    },
    advance(dt: number, stationary: boolean) {
      if (stationary) {
        lag = 0;
        step = goal;
      } else {
        lag = Math.max(0, lag - dt * 1000 * speed);
        step += (goal - step) * (1 - Math.exp(-dt * 9));
        if (Math.abs(step - goal) < 0.05) step = goal;
      }
      const end = 1 - (last - origin(last)) / minute;
      return { offset: end + lag / minute, end, duration: lag / speed, scale: goal / step, step };
    },
  };
}
