import { catchUpMs, drill, maxSampleMs, service } from "./metrics.ts";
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

// The track covers two minutes. Its right edge moves from the start of the
// drawing grid to the end, at one millisecond of data per millisecond of play.
// A fractional iteration ends the animation exactly at the newest observation.
const span = 2 * minute;
export const sweepBufferMs = 2400;
const catchUpThreshold = 5000;
const translate = (elapsed: number) => "translate3d(" + (1 - elapsed / minute) * 100 + "%,0,0)";

// The small charts crop a minute track to 36 seconds. Keep the extra bars
// needed for catch-up, but don't let a peak long off screen flatten the plots.
export const queueSeconds = 36;
export function queueHistory(frames: Frame[]) {
  const latest = frames.at(-1)!;
  const time = latest.sampled_ms;
  const start = origin(time);
  const left = time - queueSeconds * 1000;
  let peak = 10;
  const samples = [];
  for (const frame of frames) {
    if (frame.started_ms !== latest.started_ms || frame.sampled_ms < left - catchUpMs) continue;
    if (frame.sampled_ms >= left - sweepBufferMs - 1000) {
      for (const stage of stages) peak = Math.max(peak, frame[stage].queued);
    }
    // Position by measurement time so missing seconds stay empty.
    samples.push({ frame, x: (frame.sampled_ms - start) / 1000 - 0.75 });
  }
  return { time, peak, samples };
}

export function createSweep(track: HTMLElement) {
  let slide: Animation | undefined;
  let catchUp: Animation | undefined;
  let base = 0;

  function cancel() {
    slide?.cancel();
    catchUp?.cancel();
    catchUp = undefined;
    slide = undefined;
  }

  function update(time: number, stationary: boolean) {
    const grid = origin(time);
    const limit = time - grid;
    if (stationary || !track.animate) {
      cancel();
      track.style.transform = translate(limit);
      return;
    }

    const displayed = base + Number(slide?.currentTime ?? 0);
    const lag = time - displayed;
    const reset = !slide || lag > catchUpThreshold || lag < 0;
    const stopped = slide?.playState === "finished";
    const iterations = limit / span;
    if (!slide) {
      track.style.removeProperty("transform");
      slide = track.animate(
        [{ transform: translate(0) }, { transform: translate(span) }],
        { duration: span, iterations, easing: "linear", fill: "both" },
      );
    } else {
      // Extend the same compositor animation. A late poll can exhaust the
      // buffer but cannot move the track into unobserved time.
      slide.effect!.updateTiming({ iterations });
    }

    // Only seek on first paint, a grid change, or after an interruption.
    if (reset || grid !== base || stopped) {
      slide.currentTime = reset ? limit - sweepBufferMs : displayed - grid;
    }
    // Bridge a brief disconnect from the last displayed bar. The independent
    // translate eases away without interrupting the normal one-second clock.
    if (stopped && lag > catchUpThreshold && lag <= catchUpMs) {
      const distance = lag - sweepBufferMs;
      catchUp = track.animate(
        [{ translate: (distance / minute) * 100 + "%" }, { translate: "0%" }],
        { duration: Math.max(sweepBufferMs, distance * 0.75), easing: "cubic-bezier(.37,0,.63,1)" },
      );
    }
    base = grid;
    if (stopped && lag > 0) slide.play();

    // Ignore normal polling jitter. Recover larger clock differences gently,
    // without forcing a new playback rate on every incoming sample.
    const drift = reset ? 0 : lag - Math.max(sweepBufferMs - 400, Math.min(sweepBufferMs + 400, lag));
    const rate = 1 + Math.max(-0.04, Math.min(0.04, drift / 16000));
    if (slide.playbackRate !== rate) slide.playbackRate = rate;
  }

  return { update, cancel };
}
