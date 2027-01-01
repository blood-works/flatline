import test from "node:test";
import assert from "node:assert/strict";
import { catchUpMs, mergeFrames } from "../../../src/features/reliability/metrics.ts";
import { createSweep, history, minute, origin, queueHistory, queueSeconds } from "../../../src/features/reliability/strip.ts";

const start = Date.UTC(2026, 11, 30, 23, 59, 57);
const frame = (ms, n) => ({
  started_ms: start,
  sampled_ms: start + ms,
  received: 300 * n,
  completed: 280 * n,
  recovered: 10 * n,
  payment: { queued: 2 * n, down: n === 1 },
  stock: { queued: n, down: false },
  shipping: { queued: 3 * n, down: false },
});

test("the three queues share a scale and keep gaps and outages at their measured times", () => {
  const frames = [frame(0, 0), frame(1100, 1), frame(4200, 4)];
  frames[1].payment.queued = 172;
  const { samples, peak } = queueHistory(frames);
  assert.equal(peak, 172);
  assert.equal(samples[1].frame.payment.down, true);
  assert.equal(samples.length, 3);
  assert.ok(Math.abs(samples[2].x - samples[1].x - 3.1) < 1e-8);
  const old = queueHistory(frames.slice(0, 2));
  assert.equal(samples[1].x + 60, old.samples[1].x, "only the grid origin changed at midnight");
  const fresh = { ...frame(5000, 0), started_ms: start + 5000 };
  assert.deepEqual(queueHistory([...frames, fresh]), queueHistory([fresh]));
});

test("queue history retains the 36-second window during catch-up without scaling to old spikes", () => {
  const frames = Array.from({ length: 72 }, (_, i) => frame(i * 1000, 0));
  const tail = frames.length - 1 - queueSeconds - catchUpMs / 1000;
  frames[tail].stock.queued = 50_000;
  frames.at(-36).shipping.queued = 520;
  const { samples, peak } = queueHistory(frames);
  assert.equal(queueSeconds, 36);
  assert.equal(samples[0].frame, frames[tail]);
  assert.equal(peak, 520);
  assert.equal(queueHistory([frame(0, 0)]).peak, 10);
});

test("uses measured durations, keeps outages and leaves missing observations blank", () => {
  const frames = [frame(0, 0), frame(1250, 1), frame(3250, 3), frame(4250, 4)];
  const [first, gap, after] = history(frames);
  assert.equal(first.down, "Payment");
  assert.equal(first.received, 240);
  assert.equal(first.completed, 224);
  assert.equal(first.recovered, 8);
  assert.equal(gap.gap, true);
  assert.equal(after.gap, false);
  assert.equal(after.received, 300);
  assert.equal(history([frames[0], { ...frames[1], started_ms: start + 1000 }]).length, 0);
});

// Deterministic compositor clock. The chart only hands the browser new end
// times, so we can test scrolling without JS animation frames or real timers.
function chart() {
  const style = { removeProperty(key) { delete this[key]; } };
  const slides = [], bridges = [];
  const sweep = createSweep({
    style,
    animate(keyframes, timing) {
      if ("translate" in keyframes[0]) {
        bridges.push({ keyframes, timing });
        return { cancel() {} };
      }
      assert.equal(timing.easing, "linear");
      assert.equal(timing.fill, "both");
      assert.deepEqual(keyframes.map(k => k.transform), ["translate3d(100%,0,0)", "translate3d(-100%,0,0)"]);
      let current = 0;
      const slide = {
        effect: { updateTiming: (next) => Object.assign(timing, next) },
        get end() { return timing.duration * timing.iterations; },
        get currentTime() { return current; },
        set currentTime(t) { this.seeks++; current = t; },
        seeks: 0,
        playbackRate: 1,
        playState: "running",
        play() { this.playState = "running"; },
        cancel() { this.playState = "idle"; },
        tick(ms) {
          if (this.playState !== "running") return;
          current = Math.min(current + ms * this.playbackRate, this.end);
          if (current === this.end) this.playState = "finished";
        },
      };
      slides.push(slide);
      return slide;
    },
  });
  return { ...sweep, slides, bridges, style };
}

test("one continuous animation holds wall-clock speed over two minute boundaries", () => {
  const c = chart();
  c.update(start, false);
  const slide = c.slides[0];
  const initial = origin(start) + slide.currentTime;
  for (let i = 1; i <= 130; i++) {
    const time = start + i * 1000;
    slide.tick(1000);
    c.update(time, false);
    assert.equal(origin(time) + slide.currentTime, initial + i * 1000);
    assert.equal(slide.playbackRate, 1);
    assert.equal(origin(time) + slide.end, time);
  }
  assert.equal(c.slides.length, 1);
  assert.equal(slide.seeks, 1 + (origin(start + 130000) - origin(start)) / minute);
});

test("ordinary jitter and two-second polling gaps never retime or seek the displayed bars", () => {
  const c = chart();
  let time = start;
  c.update(time, false);
  const slide = c.slides[0];
  for (const elapsed of [970, 1015, 1160, 910, 1075, 2000, 870]) {
    slide.tick(elapsed);
    assert.equal(slide.playState, "running");
    const displayed = origin(time) + slide.currentTime;
    time += elapsed > 1500 ? 2000 : 1000;
    c.update(time, false);
    assert.equal(origin(time) + slide.currentTime, displayed);
    assert.equal(slide.playbackRate, 1);
  }
  assert.equal(c.slides.length, 1);
});

test("stops at the last real sample and resumes there after a stalled feed", () => {
  const c = chart();
  c.update(start, false);
  const slide = c.slides[0];
  slide.tick(4100);
  assert.equal(slide.playState, "finished");
  assert.equal(origin(start) + slide.currentTime, start);
  const next = start + 4000;
  c.update(next, false);
  assert.equal(origin(next) + slide.currentTime, start);
  assert.equal(slide.playState, "running");
  assert.ok(slide.playbackRate > 1 && slide.playbackRate <= 1.04);
  slide.tick(500);
  assert.ok(origin(next) + slide.currentTime > start);
  assert.equal(c.slides.length, 1);
});

test("a short disconnect glides from the held bar to the new measured window", () => {
  const c = chart();
  c.update(start, false);
  c.slides[0].tick(8000);
  const next = start + 8000;
  c.update(next, false);
  const [{ keyframes, timing }] = c.bridges;
  const shift = parseFloat(keyframes[0].translate) * minute / 100;
  assert.equal(origin(next) + c.slides[0].currentTime - shift, start);
  assert.equal(keyframes[1].translate, "0%");
  assert.ok(timing.duration > 0 && timing.duration < shift);
  assert.ok(shift / timing.duration < 1.5, "spread catch-up across several seconds");
});

test("a stale feed resynchronises and static or reduced-motion modes use the exact latest position", () => {
  const c = chart();
  c.update(start, false);
  c.slides[0].tick(30000);
  const latest = start + 30000;
  c.update(latest, false);
  assert.equal(c.bridges.length, 0);
  assert.ok(c.slides[0].end - c.slides[0].currentTime < 3000);
  c.update(latest, true);
  assert.equal(c.slides[0].playState, "idle");
  const expected = (1 - (latest - origin(latest)) / minute) * 100;
  assert.equal(c.style.transform, "translate3d(" + expected + "%,0,0)");
  c.update(latest, false);
  assert.equal(c.style.transform, undefined);
  c.cancel();
  assert.equal(c.slides[1].playState, "idle");
});

test("retains a point beyond the left edge even when multiple seconds arrive together", () => {
  let frames = [];
  for (let i = 0; i < 400; i++) frames = mergeFrames(frames, [frame(i * 1000, i)]);
  assert.equal(frames.length, 72);
  const latest = frames.at(-1).sampled_ms;
  const left = (latest - catchUpMs - minute - origin(latest)) / minute;
  assert.ok(history(frames)[0].left < left);
});
