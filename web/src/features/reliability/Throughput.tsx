import { useContext, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { MotionState } from "../site/useAnimation";
import type { Frame } from "./types";
import { utc } from "./metrics";
import { AnimatedNumber, AnimatedReading } from "./AnimatedNumber";
import { createSweep, history, minute, origin } from "./strip";
import "./throughput.css";

const format = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });

export function Throughput({
  frames,
  compact = false,
  live = true,
}: {
  frames: Frame[];
  compact?: boolean;
  live?: boolean;
}) {
  const samples = useMemo(() => history(frames), [frames]);
  if (!samples.length) {
    return (
      <div className="throughput-empty">Waiting for two consecutive samples to measure order rates.</div>
    );
  }
  return <Strip key={frames[0].started_ms} samples={samples} compact={compact} live={live} />;
}

function Strip({
  samples,
  compact,
  live,
}: {
  samples: ReturnType<typeof history>;
  compact: boolean;
  live: boolean;
}) {
  const latest = samples[samples.length - 1];
  const [inspected, setInspected] = useState<number | null>(null);
  const index = samples.findIndex((s) => s.time === inspected);
  const selected = index < 0 ? samples.length - 1 : index;
  const current = samples[selected];
  const value = (rate: number) => (current.gap ? "—" : format.format(rate) + "/s");
  const reading = (rate: number) =>
    current.gap ? (
      "—"
    ) : (
      <>
        <AnimatedNumber value={Math.round(rate)} instant={index >= 0 || !live} />
        /s
      </>
    );
  const status = current.gap ? "Missing sample" : current.down ? current.down + (current.test ? " outage test" : " outage") : "No outage";
  const high = Math.max(1, ...samples.map((s) => (s.gap ? 0 : Math.max(s.completed, s.received))));
  const unit = 10 ** Math.max(0, Math.floor(Math.log10(high / 3)));
  const step = Math.ceil(high / 3 / unit) * unit;
  const height = (n: number) => (100 * n) / (3 * step);
  const path = samples
    .map((s, i) => {
      if (s.gap) return "";
      const x = (s.left + s.right) * 500;
      const y = 100 - height(s.received);
      return i && !samples[i - 1].gap ? "L" + x + "," + y : "M" + x + "," + y + "h0";
    })
    .join("");
  const firstTick = Math.floor((latest.time - minute) / 10000) * 10000;
  const { paused } = useContext(MotionState);
  const plot = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [moving, setMoving] = useState(true);
  // Refill the buffer before a chart re-enters the viewport.
  const sweep = useMemo(createSweep, [moving]);
  useLayoutEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let visible = true;
    const sync = () => setMoving(visible && !document.hidden && !reduced.matches);
    const observer = new IntersectionObserver(
      ([entry]) => {
        visible = entry.isIntersecting;
        sync();
      },
      { rootMargin: "160px" },
    );
    observer.observe(plot.current!);
    document.addEventListener("visibilitychange", sync);
    reduced.addEventListener("change", sync);
    sync();
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", sync);
      reduced.removeEventListener("change", sync);
    };
  }, []);

  // Hand one measured stretch to the compositor. It can advance between
  // packets even if the main thread is busy or rendering frames infrequently.
  useLayoutEffect(() => {
    const track = strip.current!;
    const translate = (x: number) => "translate3d(" + x * 100 + "%,0,0)";
    sweep.update(latest.time, step);
    const state = sweep.advance(0, !live || !moving || paused || !track.animate);
    track.style.transform = translate(state.end);
    if (!state.duration) return;
    const slide = track.animate(
      [{ transform: translate(state.offset) }, { transform: translate(state.end) }],
      { duration: state.duration, easing: "linear" },
    );
    // Avoid waiting for a new main-thread frame before establishing time zero.
    if (document.timeline.currentTime != null) slide.startTime = document.timeline.currentTime;
    const scale =
      state.scale === 1
        ? null
        : layer.current!.animate(
            [{ transform: "scaleY(" + state.scale + ")" }, { transform: "scaleY(1)" }],
            { duration: 440, easing: "cubic-bezier(.16,.65,.24,1)" },
          );
    return () => {
      // Carry forward the rendered position before rebasing for the next packet.
      sweep.advance(Math.max(0, Number(slide.currentTime)) / 1000, false);
      slide.cancel();
      scale?.cancel();
    };
  }, [latest.time, step, sweep, live, moving, paused]);

  function inspect(event: MouseEvent<HTMLDivElement>) {
    const rect = strip.current!.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width;
    setInspected(samples.find((s) => x >= s.left && x <= s.right)?.time ?? null);
  }

  return (
    <figure
      className={compact ? "throughput compact" : "throughput"}
      aria-label="Orders per second over the last minute"
    >
      <figcaption>
        <span className="tp-received">
          Received <b>{reading(current.received)}</b>
        </span>
        <span className="tp-completed">
          Completed <b>{reading(current.completed)}</b>
        </span>
        <span className="tp-recovered" title="Completed orders that recovered from a fault">
          Recovered <b>{reading(current.recovered)}</b>
        </span>
        <span className="tp-outage" data-active={!!current.down && !current.gap}>
          {status}
        </span>
        <time>
          <AnimatedReading value={utc(current.time)} instant={index >= 0 || !live} /> UTC
        </time>
      </figcaption>
      <div
        ref={plot}
        className="tp-plot"
        role="slider"
        tabIndex={0}
        aria-label="Inspect orders per second"
        aria-valuemin={1}
        aria-valuemax={samples.length}
        aria-valuenow={selected + 1}
        aria-valuetext={[
          utc(current.time) + " UTC",
          status,
          "received " + value(current.received),
          "completed " + value(current.completed),
          "including recovered " + value(current.recovered),
        ].join(", ")}
        onPointerMove={inspect}
        onClick={inspect}
        onPointerLeave={() => setInspected(null)}
        onBlur={() => setInspected(null)}
        onKeyDown={(event) => {
          let next = selected;
          switch (event.key) {
            case "ArrowLeft":
            case "ArrowDown":
              next--;
              break;
            case "ArrowRight":
            case "ArrowUp":
              next++;
              break;
            case "Home":
              next = 0;
              break;
            case "End":
              next = samples.length - 1;
              break;
            case "Escape":
              setInspected(null);
              return;
            default:
              return;
          }
          event.preventDefault();
          const rect = strip.current!.getBoundingClientRect();
          const left = (event.currentTarget.getBoundingClientRect().left - rect.left) / rect.width;
          const first = samples.findIndex((s) => s.right > left);
          setInspected(samples[Math.min(samples.length - 1, Math.max(first, next))].time);
        }}
      >
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="tp-rule" style={{ bottom: (i * 100) / 3 + "%" }}>
            <span>
              <AnimatedNumber value={i * step} instant={!live || !moving} />
            </span>
          </div>
        ))}
        <div className="tp-window">
          <div className="tp-strip" ref={strip}>
            {samples.map(
              (s, i) =>
                (s.down || s.gap || index === i) && (
                  <div
                    key={s.time}
                    className="tp-slot"
                    data-down={!!s.down && !s.gap}
                    data-gap={s.gap}
                    data-selected={index === i}
                    style={{ left: s.left * 100 + "%", width: (s.right - s.left) * 100 + "%" }}
                  />
                ),
            )}
            <div ref={layer} className="tp-layer">
              {samples.map(
                (s) =>
                  !s.gap && (
                    <div
                      key={s.time}
                      className="tp-bar"
                      style={{
                        left: (s.left + s.right) * 50 + "%",
                        width: (s.right - s.left) * 54 + "%",
                        height: height(s.completed) + "%",
                      }}
                    >
                      {s.recovered > 0 && (
                        <div style={{ height: (s.recovered / s.completed) * 100 + "%" }} />
                      )}
                    </div>
                  ),
              )}
              <svg aria-hidden="true" viewBox="-100 0 2100 100" preserveAspectRatio="none">
                <path
                  d={path}
                  vectorEffect="non-scaling-stroke"
                  fill="none"
                  stroke="#fff"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                />
              </svg>
            </div>
            <div className="tp-axis">
              {Array.from({ length: 9 }, (_, i) => firstTick + (i - 1) * 10000).map((tick) => (
                <span
                  key={tick}
                  data-half={tick % 20000 !== 0}
                  style={{ left: ((tick - origin(latest.time)) / minute) * 100 + "%" }}
                >
                  {utc(tick)}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>
    </figure>
  );
}
